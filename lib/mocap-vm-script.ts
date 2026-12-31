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
try {
  $work = 'C:\\RGBMoCap\\work'
  if (Test-Path $work) { Remove-Item -Recurse -Force $work }
  New-Item -ItemType Directory -Path $work | Out-Null

  Invoke-WebRequest -Uri '${sourceVideoUrl}' -OutFile "$work\\input.mp4"

  Set-Location C:\\RGBMoCap
  $reconstructOut = .\\RGBMoCapCLI.cmd reconstruct "$work\\input.mp4" --model gemx --project "$work\\proj" --json 2>&1 | Out-String
  if ($reconstructOut -notmatch '"ok":\\s*true') { throw "reconstruct that bai: $reconstructOut" }

  $exportOut = .\\RGBMoCapCLI.cmd export "$work\\proj" --model gemx --format fbx --output-dir "$work\\export" --json 2>&1 | Out-String
  if ($exportOut -notmatch '"ok":\\s*true') { throw "export that bai: $exportOut" }

  $characterOut = .\\RGBMoCapCLI.cmd character "$work\\proj" --model gemx --asset "C:\\RGBMoCap\\xbot-male-target.fbx" --output "$work\\result.fbx" --json 2>&1 | Out-String
  if ($characterOut -notmatch '"ok":\\s*true') { throw "character (retarget) that bai: $characterOut" }

  $pyScript = "$work\\fbx_to_glb.py"
  @'
${FBX_TO_GLB_PYTHON}
'@ | Set-Content -Path $pyScript -Encoding utf8

  $blenderExe = 'C:\\RGBMoCap\\runtime_character\\blender.exe'
  & $blenderExe -b -P $pyScript -- "$work\\result.fbx" "$work\\result.glb"
  if (-not (Test-Path "$work\\result.glb")) { throw "Blender khong tao duoc result.glb" }

  Invoke-WebRequest -Method Put -Uri '${signedUploadUrl}' -InFile "$work\\result.glb" -ContentType 'model/gltf-binary' -Headers @{ 'x-upsert' = 'true'; 'cache-control' = 'max-age=3600' }

  Write-Output (ConvertTo-Json @{ ok = $true })
} catch {
  Write-Output (ConvertTo-Json @{ ok = $false; error = $_.Exception.Message })
  exit 1
}
`;
}
