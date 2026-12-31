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

export function buildMocapOrchestrationScript(params: {
  sourceVideoUrl: string;
  supabaseUrl: string;
  bucket: string;
  objectPath: string;
  uploadToken: string;
}): string {
  const { sourceVideoUrl, supabaseUrl, bucket, objectPath, uploadToken } = params;
  const signedUploadUrl = `${supabaseUrl}/storage/v1/object/upload/sign/${bucket}/${objectPath}?token=${uploadToken}`;

  // Lưu ý khi đọc: đây là chuỗi PowerShell, "$" là biến PowerShell (KHÔNG phải nội suy TypeScript) —
  // chỉ các giá trị truyền qua tham số hàm này (sourceVideoUrl, signedUploadUrl...) được chèn thẳng
  // vào chuỗi bằng nội suy TypeScript lúc build script, mọi "$xxx" còn lại chạy trên VM.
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

try {
  $work = 'C:\\RGBMoCap\\work'
  if (Test-Path $work) { Remove-Item -Recurse -Force $work }
  New-Item -ItemType Directory -Path $work | Out-Null

  # -UseBasicParsing: KHÔNG dùng engine Internet Explorer để parse response (mặc định của
  # Invoke-WebRequest trên PowerShell 5.1) — VM chưa chạy qua first-launch IE nên thiếu nó sẽ lỗi
  # "Internet Explorer engine is not available". Dùng basic parsing là đủ, không cần .ParsedHtml.
  Invoke-WebRequest -UseBasicParsing -Uri '${sourceVideoUrl}' -OutFile "$work\\input.mp4"

  # SỬA (phát hiện lúc test thật, job #4/#5): "2>&1" gộp stderr vào output, cùng với
  # "$ErrorActionPreference = 'Stop'" khiến PowerShell biến MỘT DÒNG LOG TIẾN TRÌNH BÌNH THƯỜNG (không
  # phải lỗi) của CLI thành lỗi nghiêm trọng và DỪNG NGAY GIỮA CHỪNG — xác nhận thật bằng cách đọc trực
  # tiếp thư mục $work\proj sau "thất bại": file kết quả SOMA/GEM-X thật đã có (reconstruct thực ra ĐANG
  # chạy đúng), chỉ là PowerShell tưởng lỗi và throw sớm. KHÔNG dùng "2>&1" nữa — chỉ bắt stdout (nơi
  # CLI in dòng JSON --json thật), để stderr (log tiến trình) chảy riêng, không bị PowerShell diễn giải
  # thành lỗi.
  Set-Location C:\\RGBMoCap
  $reconstructOut = & .\\RGBMoCapCLI.cmd reconstruct "$work\\input.mp4" --model gemx --project "$work\\proj" --json | Out-String
  $reconstructOut | Set-Content -Path "$work\\reconstruct_out.txt" -Encoding utf8
  if ($reconstructOut -notmatch '"ok":\\s*true') { throw (Get-Diag $reconstructOut "reconstruct that bai") }

  $exportOut = & .\\RGBMoCapCLI.cmd export "$work\\proj" --model gemx --format fbx --output-dir "$work\\export" --json | Out-String
  $exportOut | Set-Content -Path "$work\\export_out.txt" -Encoding utf8
  if ($exportOut -notmatch '"ok":\\s*true') { throw (Get-Diag $exportOut "export that bai") }

  $characterOut = & .\\RGBMoCapCLI.cmd character "$work\\proj" --model gemx --asset "C:\\RGBMoCap\\xbot-male-target.fbx" --output "$work\\result.fbx" --json | Out-String
  $characterOut | Set-Content -Path "$work\\character_out.txt" -Encoding utf8
  if ($characterOut -notmatch '"ok":\\s*true') { throw (Get-Diag $characterOut "character (retarget) that bai") }

  $pyScript = "$work\\fbx_to_glb.py"
  @'
${FBX_TO_GLB_PYTHON}
'@ | Set-Content -Path $pyScript -Encoding utf8

  $blenderExe = 'C:\\RGBMoCap\\runtime_character\\blender.exe'
  & $blenderExe -b -P $pyScript -- "$work\\result.fbx" "$work\\result.glb"
  if (-not (Test-Path "$work\\result.glb")) { throw "Blender khong tao duoc result.glb" }

  Invoke-WebRequest -UseBasicParsing -Method Put -Uri '${signedUploadUrl}' -InFile "$work\\result.glb" -ContentType 'model/gltf-binary' -Headers @{ 'x-upsert' = 'true'; 'cache-control' = 'max-age=3600' }

  Write-Output (ConvertTo-Json @{ ok = $true })
} catch {
  Write-Output (ConvertTo-Json @{ ok = $false; error = $_.Exception.Message })
  exit 1
}
`;
}
