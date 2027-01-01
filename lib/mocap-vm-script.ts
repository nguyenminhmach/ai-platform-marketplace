// Dựng script PowerShell chạy TRÊN VM vm-rgbmocap2 (qua Azure Run Command, xem lib/azure-vm.ts) —
// toàn bộ pipeline reconstruct → export → retarget → convert GLB → upload chạy gọn trong 1 lượt,
// vì chỉ 1 job xử lý tại 1 thời điểm (xem app/api/mocap/cron-tick/route.ts). Thư mục làm việc cố định
// và dọn sạch đầu mỗi lần chạy — không cần thư mục riêng theo jobId.
//
// Nội dung script Python bên dưới (embed nguyên văn trong 1 here-string PowerShell dạng @'...'@ —
// KHÔNG nội suy biến PowerShell bên trong) là BẢN SAO ĐÚNG của D:\RGBMoCap\fbx_to_glb_anim.py đã viết
// và test thật trong phiên trước (đã verify: strip hết mesh object, giữ armature + animation, export
// GLB bằng export_force_sampling=True để bake đúng animation). Sửa fbx_to_glb_anim.py thì PHẢI sửa
// đồng bộ đoạn string này, không có cơ chế tự đồng bộ 2 nơi.
const FBX_TO_GLB_PYTHON = `import bpy
import sys

argv = sys.argv[sys.argv.index("--") + 1:]
src_fbx, out_glb = argv[0], argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src_fbx)

for o in list(bpy.data.objects):
    if o.type == 'MESH':
        bpy.data.objects.remove(o, do_unlink=True)

arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
print("ARMATURE", arm.name, "has_action", bool(arm.animation_data and arm.animation_data.action))

bpy.ops.export_scene.gltf(
    filepath=out_glb,
    export_format='GLB',
    use_selection=False,
    export_animations=True,
    export_force_sampling=True,
    export_bake_animation=False,
)
print("DONE_FBX_TO_GLB")
`;

export type MocapPersonBox = { x: number; y: number; width: number; height: number };

// SỬA (Phase 3 — hỗ trợ nhiều người, xem kế hoạch): verify thật 2027-01-01 xác nhận GEM-X từ chối MỌI cờ
// multi-person (--find-person/--people đều bị lỗi "uses a single actor"), nhưng nếu crop video trước sao
// cho mỗi lần reconstruct chỉ còn nhìn thấy ĐÚNG 1 người, GEM-X chạy bình thường y hệt video 1-người — đã
// test thật 2 crop từ 1 video 2 người, cả 2 đều "ok":true. Kiến trúc mới: lặp pipeline cũ (reconstruct→
// export→character→Blender→upload) ĐỘC LẬP theo từng box khách đã vẽ, KHÔNG dùng --find-person/--people
// nữa. boxes rỗng = hành vi cũ y hệt (1 người, không crop) — video 1 người không đổi 1 bit nào.
export function buildMocapOrchestrationScript(params: {
  sourceVideoUrl: string;
  jobId: number;
  boxes: MocapPersonBox[];
  callbackUrl: string;
  vmCallbackSecret: string;
}): string {
  const { sourceVideoUrl, jobId, boxes, callbackUrl, vmCallbackSecret } = params;
  // Sentinel {width:0,height:0} = "không crop, dùng thẳng video gốc" — đúng 1 phần tử khi boxes rỗng,
  // giữ nguyên hành vi 1-người cũ tuyệt đối (không crop nghĩa là không mất tí chất lượng/độ phân giải nào).
  const effectiveBoxes = boxes.length > 0 ? boxes : [{ x: 0, y: 0, width: 0, height: 0 }];
  const boxesJson = JSON.stringify(effectiveBoxes).replace(/'/g, "''"); // escape cho PowerShell single-quote string

  // Lưu ý khi đọc: đây là chuỗi PowerShell, "$" là biến PowerShell (KHÔNG phải nội suy TypeScript) —
  // chỉ các giá trị truyền qua tham số hàm này được chèn thẳng vào chuỗi bằng nội suy TypeScript lúc
  // build script, mọi "$xxx" còn lại chạy trên VM.
  return `$ErrorActionPreference = 'Stop'

# Capture lỗi tự kiểm soát độ dài (đầu + cuối) — phát hiện lúc test thật: để mặc định Azure/PowerShell
# tự cắt chuỗi lỗi quá dài sẽ ra chuỗi cụt vô nghĩa (vd "gemx_reconstruct…", mất hết nội dung lỗi thật).
# Lấy cả đoạn ĐẦU (thường là tên lệnh/bước) và đoạn CUỐI (traceback Python thường để lỗi thật ở cuối).
function Get-Diag($text, $label) {
  $t = [string]$text
  if ($t.Length -le 1200) { return "$label : $t" }
  $head = $t.Substring(0, 600)
  $tail = $t.Substring($t.Length - 600)
  return "$label (dau): $head ... $label (cuoi): $tail"
}

$work = 'C:\\RGBMoCap\\work'
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Path $work | Out-Null

# -UseBasicParsing: KHÔNG dùng engine Internet Explorer để parse response (mặc định của
# Invoke-WebRequest trên PowerShell 5.1) — VM chưa chạy qua first-launch IE nên thiếu nó sẽ lỗi
# "Internet Explorer engine is not available". Dùng basic parsing là đủ, không cần .ParsedHtml.
Invoke-WebRequest -UseBasicParsing -Uri '${sourceVideoUrl}' -OutFile "$work\\input.mp4"

$ffmpeg = 'C:\\RGBMoCap\\tools\\bin\\ffmpeg.exe'
$blenderExe = 'C:\\RGBMoCap\\runtime_character\\blender.exe'
$boxes = '${boxesJson}' | ConvertFrom-Json
$results = @()

for ($i = 0; $i -lt $boxes.Count; $i++) {
  $personIndex = $i + 1
  $box = $boxes[$i]
  try {
    $personWork = "$work\\p$personIndex"
    New-Item -ItemType Directory -Path $personWork | Out-Null
    $personVideo = "$personWork\\input.mp4"

    if ($box.width -gt 0 -and $box.height -gt 0) {
      # Đúng phát hiện verify thật: GEM-X không cần biết có nhiều người — chỉ cần KHÔNG THẤY người khác
      # trong khung hình. Crop cứng theo toạ độ khách đã vẽ, không dùng cờ --find-person/--people nào.
      & $ffmpeg -y -i "$work\\input.mp4" -vf "crop=$($box.width):$($box.height):$($box.x):$($box.y)" -c:v libx264 -crf 18 -an $personVideo
      if (-not (Test-Path $personVideo)) { throw "ffmpeg crop khong tao duoc video cho nguoi $personIndex" }
    } else {
      Copy-Item "$work\\input.mp4" $personVideo
    }

    # SỬA (phát hiện lúc test thật, job #4/#5): "2>&1" gộp stderr vào output, cùng với
    # "$ErrorActionPreference = 'Stop'" khiến PowerShell biến MỘT DÒNG LOG TIẾN TRÌNH BÌNH THƯỜNG (không
    # phải lỗi) của CLI thành lỗi nghiêm trọng và DỪNG NGAY GIỮA CHỪNG. KHÔNG dùng "2>&1" nữa — chỉ bắt
    # stdout (nơi CLI in dòng JSON --json thật), để stderr (log tiến trình) chảy riêng.
    Set-Location C:\\RGBMoCap
    $reconstructOut = & .\\RGBMoCapCLI.cmd reconstruct "$personVideo" --model gemx --project "$personWork\\proj" --json | Out-String
    if ($reconstructOut -notmatch '"ok":\\s*true') { throw (Get-Diag $reconstructOut "reconstruct_p$personIndex that bai") }

    $exportOut = & .\\RGBMoCapCLI.cmd export "$personWork\\proj" --model gemx --format fbx --output-dir "$personWork\\export" --json | Out-String
    if ($exportOut -notmatch '"ok":\\s*true') { throw (Get-Diag $exportOut "export_p$personIndex that bai") }

    $characterOut = & .\\RGBMoCapCLI.cmd character "$personWork\\proj" --model gemx --asset "C:\\RGBMoCap\\xbot-male-target.fbx" --output "$personWork\\result.fbx" --json | Out-String
    if ($characterOut -notmatch '"ok":\\s*true') { throw (Get-Diag $characterOut "character_p$personIndex that bai") }

    $pyScript = "$personWork\\fbx_to_glb.py"
    @'
${FBX_TO_GLB_PYTHON}
'@ | Set-Content -Path $pyScript -Encoding utf8
    & $blenderExe -b -P $pyScript -- "$personWork\\result.fbx" "$personWork\\result.glb"
    if (-not (Test-Path "$personWork\\result.glb")) { throw "Blender khong tao duoc result.glb cho nguoi $personIndex" }

    # Xin signed upload URL ĐÚNG LÚC CẦN (không pre-generate — xem app/api/mocap/request-upload-url).
    $callbackBody = ConvertTo-Json @{ jobId = ${jobId}; personIndex = $personIndex } -Compress
    $callbackResp = Invoke-WebRequest -UseBasicParsing -Method Post -Uri '${callbackUrl}' -Headers @{ 'Authorization' = 'Bearer ${vmCallbackSecret}'; 'Content-Type' = 'application/json' } -Body $callbackBody
    $callbackJson = $callbackResp.Content | ConvertFrom-Json
    # SỬA (phát hiện lúc test thật, job #9): "$personIndex:" trong chuỗi PowerShell bị hiểu nhầm là cú
    # pháp scope/ổ đĩa (vd "$env:PATH") vì dấu ":" đứng ngay sau tên biến — lỗi parse NGAY LÚC TẢI SCRIPT
    # (ParserError: InvalidVariableReferenceWithDrive), khiến TOÀN BỘ job fail ngay tức khắc, chưa chạy
    # được dòng nào. Dùng \${personIndex} (dấu ngoặc nhọn phân định rõ tên biến) để hết nhập nhằng.
    if (-not $callbackJson.ok) { throw "khong xin duoc upload url cho nguoi \${personIndex}: $($callbackJson.error)" }

    Invoke-WebRequest -UseBasicParsing -Method Put -Uri $callbackJson.uploadUrl -InFile "$personWork\\result.glb" -ContentType 'model/gltf-binary' -Headers @{ 'x-upsert' = 'true'; 'cache-control' = 'max-age=3600' }

    $results += @{ personIndex = $personIndex; ok = $true }
  } catch {
    # Mỗi người có try/catch RIÊNG — 1 người lỗi không dừng vòng lặp, ghi nhận lỗi rồi làm tiếp người sau
    # (đúng quyết định user: báo "xong" kèm cảnh báo thay vì fail cả job nếu còn ít nhất 1 người OK).
    $results += @{ personIndex = $personIndex; ok = $false; error = $_.Exception.Message }
  }
}

Write-Output (ConvertTo-Json @{ ok = $true; personCount = $boxes.Count; results = $results } -Depth 6 -Compress)
`;
}
