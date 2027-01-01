"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import type { EstimatedPose } from "@/lib/pose-types";
// SỬA (phản hồi thật user: "kéo tay nhân vật tới 1 toạ độ, cánh tay tự uốn theo" — Inverse Kinematics) —
// BAN ĐẦU định dùng `CCDIKSolver` có sẵn của three.js, nhưng nó bắt "đích" (target) phải là 1 bone THẬT
// nằm trong skeleton.bones — push thêm 1 bone giả vào mảng đó đã gây hỏng skinning của MỌI nhân vật khi
// cảnh có từ 2 nhân vật trở lên (lỗi thật phát hiện lúc test, xem ghi chú đầy đủ ở buildArmIK) — bỏ hẳn,
// tự viết lại đúng công thức CCD của nó (xem solveArmIK) chạy trên tham chiếu Object3D trực tiếp, không
// đụng gì tới skeleton.bones/boneInverses nữa.

// SỬA (phản hồi thật user: "đưa người 3D từ bên tạo ánh sáng sang thay" — khối mannequin đơn giản
// buildMannequin() quá thô so với model người thật dùng bên khung ánh sáng/camera) — dùng chung đúng 1
// model .glb ("Man" by Quaternius, CC0, public/models/man.glb — xem components/story-video/
// LightSphereModal.tsx đã dùng model này trước). Tải 1 LẦN DUY NHẤT (Promise cache module-level, không
// phải mỗi lần đổi characters lại tải lại), các nhân vật sau nhân bản từ cùng 1 template bằng
// SkeletonUtils.clone (an toàn cho cả model có rig/skeleton, khác .clone() thường dễ vỡ xương).
// SỬA (phản hồi thật user: trang "3D Builder" cần 4 dáng người khác nhau — Nữ/Nam/Thanh niên/Trẻ em,
// lấy từ Mixamo rồi xuất qua Blender, xem public/models/{female,man-adult,youth,child}.glb) — đổi từ
// 1 model CỐ ĐỊNH sang cache theo TỪNG đường dẫn model (Map thay vì 1 Promise đơn), vẫn giữ nguyên hành
// vi cũ cho mọi nơi gọi KHÔNG truyền modelUrl (mặc định "/models/man.glb" — Story Video/LightSphereModal
// không đổi gì cả, chỉ "3D Builder" mới dùng đường dẫn khác qua PositionedCharacter.modelUrl).
// SỬA (phản hồi thật user: "chưa cho nhân vật vào 3D được" — gốc lỗi THẬT SỰ: 4 model Mixamo mới
// (female/man-adult/youth/child) xuất qua Blender có bật nén Draco (xem scratchpad/fbx_to_glb_compressed.py
// — export_draco_mesh_compression_enable=True, để giảm dung lượng ~55MB xuống còn vài MB), nhưng
// GLTFLoader() ở đây trước giờ KHÔNG gắn DRACOLoader — tải model nào có nén Draco sẽ LUÔN reject (model cũ
// man.glb không nén Draco nên trước giờ không lộ lỗi này), bị effect gọi .catch(() => null) NUỐT ÂM THẦM,
// nên nhân vật biến mất khỏi khung 3D mà không báo lỗi gì. Gắn thêm DRACOLoader trỏ tới file giải mã đã
// copy sẵn từ node_modules/three vào public/draco/ (tự host, không phụ thuộc mạng ngoài).
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath("/draco/");
// SỬA (phản hồi thật user: "xây dựng tính năng Motions" — phát hiện xbot-male.glb/xbot-female.glb vừa gắn
// animation Mixamo qua Blender) — trước đây hàm này resolve thẳng `gltf.scene`, ÂM THẦM BỎ QUA
// `gltf.animations` (mảng AnimationClip baked sẵn trong file .glb) — không có cách nào phát hiện/chơi được
// động tác dù file đã có sẵn. Đổi sang trả về CẢ scene lẫn animations, cache theo cặp luôn (modelPromiseCache
// vẫn giữ 1 promise/modelUrl như cũ, chỉ đổi kiểu dữ liệu resolve).
const modelPromiseCache = new Map<string, Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>>();
function loadManModel(modelUrl: string = "/models/man.glb"): Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }> {
  let cached = modelPromiseCache.get(modelUrl);
  if (!cached) {
    cached = new Promise((resolve, reject) => {
      const loader = new GLTFLoader();
      loader.setDRACOLoader(dracoLoader);
      loader.load(
        modelUrl,
        (gltf) => resolve({ scene: gltf.scene, animations: gltf.animations }),
        undefined,
        (err) => reject(err)
      );
    });
    modelPromiseCache.set(modelUrl, cached);
  }
  return cached;
}

// SỬA (phản hồi thật user: kéo nhân vật ra xa trong ô 3D làm chấm trên ảnh 2D bị đẩy vọt lên TRỜI, vượt
// quá cả đường chân trời thật của ảnh) — công thức cũ quy đổi độ sâu 3D -> toạ độ y ảnh 2D TUYẾN TÍNH
// (coi "xa vô hạn" luôn tiến thẳng tới mép TRÊN cùng, y=0), không biết chân trời thật nằm đâu trong ảnh.
// Đổi sang công thức "mặt phẳng nền" kiểu pinhole camera: độ sâu 0 (ngay trước camera) -> y=1 (mép dưới,
// như cũ), độ sâu tiến ra xa -> y tụ dần về ĐÚNG horizonY (vị trí chân trời thật, do AI ước lượng riêng
// cho từng ảnh — xem lib/story-video.ts estimateLocationHorizon), không bao giờ vượt qua nó nữa.
// DEPTH_SCALE là hằng số định hình tốc độ tụ (không phải thông số camera thật đo được, chỉ là xấp xỉ
// cảm quan) — chọn bằng nửa SPREAD_Z=5 hiện có để ở độ sâu tối đa (5) vẫn còn cách chân trời 1 khoảng rõ
// rệt (y vẫn cách horizonY một đoạn ~1/3 còn lại), tránh dính sát chân trời ngay cả khi đã kéo hết cỡ.
const DEPTH_SCALE = 2.5;

function depthToY2D(depth: number, horizonY: number): number {
  const d = Math.max(0, depth);
  return horizonY + (1 - horizonY) * (DEPTH_SCALE / (DEPTH_SCALE + d));
}

// SỬA (lỗi thật phát hiện qua ảnh user chụp: "top view sai hướng" — ảnh xem trước bị xoay lệch bất thường
// khi pitch gần thẳng đứng, vd preset "Top wide" pitch=80°) — nguyên nhân: mọi chỗ gọi .lookAt() trong
// file này (camera orbit chính, vật thể camera, previewCam) đều dùng up MẶC ĐỊNH (0,1,0) làm trục tham
// chiếu để tính hướng "phải"/"lên" cục bộ của camera — three.js tính trục phải bằng cross(up, forward);
// khi forward GẦN SONG SONG với up THẬT (camera nhìn gần thẳng đứng, pitch tiến gần 90°) thì phép cross
// gần suy biến (độ dài gần 0), kết quả hướng "lên" của khung hình trở nên KHÔNG ỔN ĐỊNH — chỉ cần sai số
// làm tròn nhỏ cũng đủ làm khung hình xoay lệch ngẫu nhiên quanh trục ngắm (đúng hiện tượng "gimbal lock"
// kinh điển). Thay vì dùng (0,1,0) cố định, tính up THEO ĐÚNG CÔNG THỨC ĐẠO HÀM của vị trí camera orbit
// theo pitch (tiếp tuyến hướng "pitch tăng dần" tại đúng điểm camera đang đứng) — công thức này vẫn hữu
// hạn và liên tục tại MỌI pitch kể cả 90° tuyệt đối (khác hẳn (0,1,0) chỉ ổn định khi forward nằm ngang),
// nên không còn suy biến nữa, khung hình luôn xoay mượt, nhất quán theo đúng azimuth/pitch đang đặt.
function computeOrbitUpVector(azimuth: number, pitch: number, roll: number, out: THREE.Vector3): THREE.Vector3 {
  out.set(-Math.sin(azimuth) * Math.sin(pitch), Math.cos(pitch), -Math.cos(azimuth) * Math.sin(pitch));
  if (roll !== 0) {
    const dir = new THREE.Vector3(
      -Math.sin(azimuth) * Math.cos(pitch),
      -Math.sin(pitch),
      -Math.cos(azimuth) * Math.cos(pitch)
    ).normalize();
    out.applyAxisAngle(dir, roll);
  }
  return out;
}

// Chiều ngược: từ điểm bấm trên ảnh 2D (y 0..1) suy ra độ sâu 3D tương ứng. Bấm đúng hoặc phía TRÊN
// đường chân trời (vùng trời/quá xa) không có độ sâu hữu hạn thật — trả về độ sâu tối đa cho phép.
function y2DToDepth(y2D: number, horizonY: number, maxDepth: number): number {
  if (y2D <= horizonY) return maxDepth;
  const depth = ((1 - horizonY) * DEPTH_SCALE) / (y2D - horizonY) - DEPTH_SCALE;
  return Math.min(maxDepth, Math.max(0, depth));
}

export type PositionedCharacter = {
  url: string;
  name: string;
  color: string;
  // Toạ độ chuẩn hoá 0..1 đã chọn trên ảnh 2D (xem locationPositions ở VideoTuYTuongClient.tsx) — x:
  // trái(0)->phải(1), y: xa(0, gần đỉnh ảnh)->gần(1, gần đáy ảnh).
  x: number;
  y: number;
  // SỬA (phản hồi thật user: "di chuyển được nhưng không xoay được, tạo 2 mũi tên vòng tròn quanh nhân
  // vật để xoay") — góc xoay quanh trục đứng Y (radian), lưu lại để không mất khi dựng lại mannequin
  // (characters đổi reference liên tục, xem effect "Dựng lại mannequin" bên dưới). Chỉ ẢNH HƯỞNG HIỂN
  // THỊ 3D, KHÔNG gửi vào mask lúc tạo ảnh/video thật (mask chỉ là 1 vùng trắng hình chữ nhật, không
  // biểu đạt được hướng quay) — thuần công cụ xem trước/dàn cảnh.
  rotationY?: number;
  // SỬA (phản hồi thật user, gửi ảnh mẫu "Edit Pose": "vòng cung màu đỏ để nhân vật xoay tròn theo kiểu
  // nằm ngửa, vòng cung màu xanh xoay nhân vật theo kiểu nằm nghiêng") — 2 trục xoay thêm, cùng đơn vị
  // radian như rotationY, lưu lại để không mất khi dựng lại mannequin (giống rotationY).
  rotationX?: number; // ngả người trước/sau (gật đầu) — tay cầm đỏ
  rotationZ?: number; // nghiêng người trái/phải (lật người) — tay cầm xanh dương
  // SỬA (phản hồi thật user: "3D Builder" cần 4 dáng người khác nhau) — đường dẫn .glb riêng cho nhân
  // vật này, tuỳ chọn. Bỏ trống thì dùng mặc định "/models/man.glb" (hành vi cũ, không đổi gì cho các
  // nơi gọi hiện có — Story Video/LightSphereModal không truyền field này).
  modelUrl?: string;
  // THÊM (tính năng "so sánh 3D với ảnh gốc") — URL ảnh 2D tham khảo đã dùng để tạo dáng nhân vật này gần
  // nhất (qua AI LLM/MediaPipe/Click khớp tay) — lưu lại để nút "So sánh với ảnh gốc" biết dùng ảnh nào,
  // không bắt user tải lại ảnh lần nữa. undefined = nhân vật này chưa từng tạo dáng từ ảnh nào.
  referencePhotoUrl?: string;
  // SỬA (phản hồi thật user: "không có chiều lên xuống à" — xác nhận muốn thêm mũi tên lên/xuống để
  // nhấc nhân vật khỏi mặt sàn, vd đứng lên bậc thang) — độ cao world unit so với mặt sàn (0 = đứng
  // ngay trên sàn, mặc định khi bỏ trống). Chỉ ảnh hưởng hiển thị 3D, không đụng tới x/y (vị trí ngang
  // trên ảnh 2D) hay groundOffset riêng của từng model (chân vẫn chạm đúng world Y=elevationY).
  elevationY?: number;
  // SỬA (phản hồi thật user, gửi ảnh Thanh niên_1 đứng lệch hẳn khỏi path sau khi kéo/co giãn: "Nam_1
  // không nằm đúng điểm đầu path sau khi kéo") — root cause thật: khi path (được gán làm đích) kéo RA
  // NGOÀI phạm vi lưới nhân vật chuẩn (x thường trong [-2.5,2.5], depth trong [0,5] — path thì KHÔNG bị
  // khoá biên, tự do kéo ra xa tuỳ ý, xem togglePathMode), việc báo vị trí mới qua onCharacterMove(x2D,y2D)
  // rồi để hiệu ứng "Dựng lại mannequin" tự suy ngược ra world X/Z từ x2D/y2D BỊ CLAMP [0,1] làm MẤT THÔNG
  // TIN vị trí thật (World position vượt biên bị kẹp về biên, suy ngược sai hẳn) — nhân vật "giật" về 1
  // chỗ sai hoàn toàn mỗi khi effect dựng lại mannequin chạy (vd thêm/xoá nhân vật khác). Thêm 2 field MỚI
  // này, lưu THẲNG world X/Z tuyệt đối (không qua x2D/y2D, không giới hạn biên) — giống hệt tinh thần
  // elevationY đã làm cho trục Y — CHỈ dùng khi nhân vật đang đứng trên 1 path (xem onCharacterWorldXZ +
  // chỗ đọc ở effect "Dựng lại mannequin"), undefined thì rơi về công thức x2D/y2D cũ (hành vi không đổi
  // cho mọi trường hợp khác).
  pathWorldX?: number;
  pathWorldZ?: number;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel thông số nhân vật kiểu TopView: "Transform > Scale") —
  // tỉ lệ co giãn riêng từng trục, mặc định 1 (kích thước gốc) nếu bỏ trống. Áp lên group CHA (không đụng
  // tới model.scale — đã dùng riêng để chuẩn hoá chiều cao thật giữa các model .glb khác nhau, xem
  // templateMeta ở effect "Dựng lại mannequin") nên 2 lớp scale độc lập, không chồng chéo ý nghĩa.
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
  // SỬA (phản hồi thật user, cùng ảnh mẫu: toggle "Show label" trong panel thông số) — hiện/ẩn nhãn tên
  // nổi phía trên đầu nhân vật, mặc định true (hiện) nếu bỏ trống, khớp đúng trạng thái mặc định trong
  // ảnh mẫu (toggle đang bật sẵn).
  showLabel?: boolean;
  // SỬA (phản hồi thật user, panel thông số nhân vật: "làm luôn Material") — màu tint dạng hex (vd
  // "#ff0000"), nhân màu đè lên TOÀN BỘ vật liệu model — xem chỗ áp dụng ở effect "Dựng lại mannequin".
  // Mặc định "#ffffff" (không đổi màu gì, giữ nguyên gốc) nếu bỏ trống.
  tintColor?: string;
  // SỬA (phản hồi thật user: "tạo Props" — thêm đồ vật kiểu ghế/bàn/tủ vào cảnh, dùng CHUNG hệ thống
  // nhân vật này vì đã có sẵn đủ gizmo di chuyển/xoay/scale) — effect "Dựng lại mannequin" mặc định luôn
  // tự ĐO LẠI chiều cao thật của model rồi co giãn cho KHỚP ĐÚNG characterHeightUnits (TARGET_HEIGHT, vd
  // 1.0 = chiều cao người lớn) — hợp lý cho nhân vật (X Bot/Y Bot cao thấp khác nhau cần quy về 1 chuẩn),
  // nhưng SAI hoàn toàn cho đồ vật (1 cái ghế cao ~0.45m sẽ bị kéo giãn bằng hẳn người lớn 1.0 nếu áp
  // đúng công thức đó). true = bỏ qua hẳn bước tự đo-co-giãn-theo-chiều-cao, giữ nguyên tỉ lệ MODEL GỐC
  // (thường đã tạo đúng theo đơn vị mét thật) — dùng field scaleX/Y/Z phía trên (đặt sẵn qua
  // CharacterPreset.scale lúc thêm vào cảnh) làm hệ số quy đổi mét-thật -> world unit của cảnh.
  rawScale?: boolean;
  // SỬA (phản hồi thật user: "khi nhấn vào Original chưa được" — lỗi thật phát hiện: trước đây lưu
  // pathFacing THẲNG vào group.userData (không qua props), nhưng effect "Dựng lại mannequin" XOÁ+DỰNG LẠI
  // TOÀN BỘ group mỗi khi `characters` đổi (gần như MỌI tương tác: kéo gizmo, gọi onCharacterMove/Rotate —
  // kể cả chính setPathTarget/setPathFacing cũng tự gọi 2 cái đó), group MỚI không hề biết userData cũ có
  // gì — pathFacing vừa set xong bị XOÁ SẠCH ngay khung hình kế tiếp, lúc nào đọc lại cũng về mặc định
  // "path". Phải lưu NGAY TRONG state cha (giống hệt rotationY/scaleX...) để sống sót qua mọi lần dựng
  // lại — xem onCharacterPathFacing + chỗ gán group.userData.pathFacing = ch.pathFacing trong effect đó.
  pathFacing?: "path" | "original";
  // SỬA (phản hồi thật user: "Original nhân vật không trả về ban đầu" — hiểu sai ý "Original" lúc đầu:
  // tưởng là "đứng yên, không xoay thêm nữa" (giữ nguyên rotation HIỆN TẠI), nhưng ý thật của user là
  // "XOAY TRẢ VỀ đúng hướng nhân vật đang đứng TRƯỚC KHI bị path xoay" — cần 1 ảnh chụp (snapshot) rotationY
  // THẬT tại đúng khoảnh khắc path BẮT ĐẦU can thiệp (lần đầu gán làm đích + facing="path"), lưu lại để
  // "Original" có cái mà xoay VỀ, không chỉ đơn thuần dừng tay. Chỉ chụp 1 LẦN DUY NHẤT (undefined mới
  // chụp) — nếu không, mỗi lần bấm qua lại Path/Original sẽ liên tục ghi đè mất "bản gốc" thật.
  preFacingRotationY?: number;
  // SỬA (phản hồi thật user: "đã gán nhân vật hay camera lên path thì nó được gắn cố định — dùng tay cầm
  // kéo ra, khi bỏ chuột ra nó lại trở về vị trí cũ trên path — làm 1 nút bên cạnh nút Path, chỉ khi nhấn
  // nút đó thì tay kéo mới kéo ra được" — mặc định true (khoá) ngay khi được gán làm đích path: kéo tay
  // cầm RIÊNG của vật thể (không phải tay cầm di chuyển path) vẫn di chuyển được TRONG LÚC kéo (phản hồi
  // thị giác bình thường), nhưng BUÔNG CHUỘT RA thì tự bật lại setPathTarget() đưa về đúng điểm đầu path +
  // facing đã chọn — xem "dragging-changed" của transformControls. false = mở khoá, buông tay giữ nguyên
  // vị trí vừa kéo như bình thường.
  pathLocked?: boolean;
  // SỬA (phản hồi thật user: "làm thêm nút gộp nhân vật... muốn gộp 2 nhân vật lại với nhau" — xác nhận
  // qua AskUserQuestion: gộp = di chuyển/xoay CÙNG NHAU như 1 khối) — các nhân vật có CÙNG groupId (chuỗi
  // bất kỳ, sinh ra lúc gộp lần đầu — xem toggleGroupMember ở ThreeDBuilderClient.tsx) thuộc 1 nhóm; kéo
  // gizmo/vòng xoay của 1 người trong nhóm sẽ áp cùng độ dịch chuyển/góc xoay cho mọi người còn lại trong
  // CÙNG nhóm đó (xem objectChange/applyRingDrag). undefined = không thuộc nhóm nào (mặc định).
  groupId?: string;
};

type Props = {
  locationUrl: string;
  characters: PositionedCharacter[];
  // Ảnh độ sâu Fal trả về (xem nút "Dựng khối 3D" ở VideoTuYTuongClient.tsx) — tuỳ chọn, nếu chưa gọi
  // hoặc chưa xong thì khung 3D vẫn hiển thị bình thường (chỉ mannequin + sàn phẳng), không chặn gì cả.
  // KHÔNG còn dùng để dựng lưới địa hình gồ ghề nữa (đã bỏ hẳn, luôn sàn phẳng — xem ghi chú ở
  // buildGroundDepthCalibration) — chỉ dùng để hiệu chuẩn vị trí 2D<->3D thật cho chính xác.
  depthImageUrl?: string | null;
  // Mask PNG "mặt đất" từ fal-ai/sam-3/image (prompt "ground", alpha>0 = thuộc vùng mặt đất) — dùng cho
  // buildGroundDepthCalibration để hiệu chuẩn vị trí 2D<->3D chính xác theo đúng hình học thật của ảnh.
  // Tuỳ chọn, null thì rơi về công thức horizonY xấp xỉ (xem y2DToDepthResolved/depthToY2DResolved).
  groundMaskUrl?: string | null;
  // SỬA (phản hồi thật user: muốn kiểm chứng trực quan điểm 2D nào tương ứng điểm nào trong 3D, không
  // cần gắn hẳn 1 nhân vật thật) — danh sách điểm test tạm thời (không lưu DB, không liên quan nhân
  // vật), hiện thành chấm đỏ đánh số 1,2,3... tại đúng vị trí tương ứng trong khung 3D, dùng công thức
  // world-mapping Y HỆT nhân vật thật (xem mannequin-building effect bên dưới).
  testPoints?: { x: number; y: number }[];
  // SỬA (phản hồi thật user: muốn nút "Di chuyển" hiện gizmo mũi tên XYZ kéo nhân vật trực tiếp trong
  // khung 3D, kéo xong thì vị trí trên ảnh 2D cũng cập nhật theo — tham khảo TopView Film Studio) — báo
  // ngược lên component cha (VideoTuYTuongClient.tsx) mỗi khi kéo xong vị trí 1 nhân vật, để cập nhật
  // locationPositions giữ đồng bộ với chấm đánh dấu trên ảnh 2D. Không bắt buộc — thiếu thì nút "Di
  // chuyển" vẫn hiện nhưng kéo xong không lưu lại vị trí mới.
  onCharacterMove?: (characterUrl: string, pos: { x: number; y: number }) => void;
  // Báo ngược lên component cha khi khách xoay 1 nhân vật qua gizmo xoay (chế độ "Di chuyển" -> bấm
  // chuyển sang "Xoay") — tách riêng khỏi onCharacterMove vì đây là 1 giá trị khác (radian), không phải
  // toạ độ x/y, để component cha gộp đúng vào đúng field rotationY khi lưu locationPositions.
  onCharacterRotate?: (characterUrl: string, rotationY: number) => void;
  // Tương tự onCharacterRotate nhưng cho 2 trục mới (xem rotationX/rotationZ ở PositionedCharacter).
  onCharacterRotateX?: (characterUrl: string, rotationX: number) => void;
  onCharacterRotateZ?: (characterUrl: string, rotationZ: number) => void;
  // SỬA (phản hồi thật user: "không có chiều lên xuống à" — thêm mũi tên trục Y kéo nhân vật cao/thấp
  // hơn mặt sàn) — báo ngược độ cao mới (world unit, 0 = sàn) tương tự onCharacterMove/onCharacterRotate,
  // để component cha lưu lại elevationY, không mất khi dựng lại mannequin.
  onCharacterElevate?: (characterUrl: string, elevationY: number) => void;
  // SỬA (phản hồi thật user, gửi ảnh Thanh niên_1 lệch khỏi path — xem ghi chú đầy đủ ở
  // PositionedCharacter.pathWorldX/pathWorldZ) — báo world X/Z TUYỆT ĐỐI, KHÔNG qua x2D/y2D, dùng riêng
  // cho trường hợp nhân vật đang bị path (được gán làm đích) kéo đi — path không bị khoá biên như nhân vật
  // nên world X/Z có thể vượt xa phạm vi x2D/y2D [0,1] biểu đạt được.
  onCharacterWorldXZ?: (characterUrl: string, worldX: number, worldZ: number) => void;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel thông số nhân vật kiểu TopView) — báo ngược tỉ lệ co giãn
  // mới lên component cha, tương tự onCharacterElevate, để lưu lại scaleX/Y/Z không mất khi dựng lại
  // mannequin. Component cha gọi khi khách gõ số vào ô Scale ở panel (không có gizmo kéo scale trong
  // khung 3D, chỉ nhập số).
  onCharacterScale?: (characterUrl: string, scale: { x: number; y: number; z: number }) => void;
  // SỬA (phản hồi thật user: "khi nhấn vào Original chưa được" — xem ghi chú đầy đủ ở PositionedCharacter.
  // pathFacing) — báo ngược lựa chọn Facing mới lên component cha để lưu vào state (sống sót qua mọi lần
  // dựng lại mannequin), tương tự onCharacterScale ở trên.
  onCharacterPathFacing?: (characterUrl: string, facing: "path" | "original") => void;
  // SỬA (phản hồi thật user: "Original nhân vật không trả về ban đầu") — báo ngược snapshot rotationY
  // chụp lúc path LẦN ĐẦU can thiệp, để "Original" biết phải xoay TRẢ VỀ đâu — xem ghi chú đầy đủ ở
  // PositionedCharacter.preFacingRotationY.
  onCharacterPreFacingRotation?: (characterUrl: string, rotationY: number) => void;
  // SỬA (phản hồi thật user: "gắn cố định lên path, 1 nút để mở khoá mới kéo ra được") — báo ngược lựa
  // chọn khoá/mở khoá mới lên state cha, xem ghi chú đầy đủ ở PositionedCharacter.pathLocked.
  onCharacterPathLocked?: (characterUrl: string, locked: boolean) => void;
  // SỬA (cùng ảnh mẫu panel) — báo ngược lên component cha mỗi khi khách CHỌN/BỎ CHỌN 1 nhân vật (bấm
  // trúng nhân vật, bấm "Bỏ chọn", bấm chỗ trống, hoặc nhân vật đang chọn bị xoá khỏi danh sách) — để cha
  // biết hiện panel thông số của ai, hoặc ẩn hẳn panel khi không còn chọn ai. url=null nghĩa là bỏ chọn.
  onCharacterSelect?: (characterUrl: string | null) => void;
  // SỬA (phản hồi thật user: "hiện tại nhân vật vẫn chưa xoá bằng nhấn nút trên bàn phím được" — trước
  // đây phím Delete/Backspace CỐ Ý CHỈ xoá camera, không áp dụng cho nhân vật — xác nhận lại qua yêu cầu
  // mới: giờ MUỐN áp dụng luôn cho nhân vật) — khi đang chọn 1 nhân vật (không phải camera) mà bấm
  // Delete/Backspace, gọi callback này với url nhân vật đó — cha tự xoá khỏi mảng `characters` (xem
  // removeCharacter bên ThreeDBuilderClient.tsx). Component này KHÔNG tự xoá group khỏi scene cho nhân
  // vật (khác camera, quản lý nội bộ hoàn toàn) — nhân vật sống trong state của CHA, xoá group trực tiếp
  // ở đây sẽ bị effect "Dựng lại mannequin" ghi đè lại ngay (characters vẫn còn phần tử đó).
  onCharacterDeleteRequest?: (characterUrl: string) => void;
  // SỬA (cùng ảnh mẫu panel) — báo ngược TOẠ ĐỘ THẾ GIỚI thật (world unit/radian) của nhân vật ĐANG CHỌN
  // mỗi khi nó đổi (dựng lại mannequin, kéo gizmo dịch chuyển/xoay) — để panel "Transform" hiện đúng số
  // LIVE theo đúng những gì gizmo đang làm, không cần cha tự quy đổi lại từ x/y chuẩn hoá 0..1 (vốn cần
  // đúng groundCalib nội bộ của component này mới chính xác tuyệt đối — xem y2DToDepthResolved).
  onCharacterTransform?: (
    characterUrl: string,
    transform: {
      worldX: number;
      worldY: number;
      worldZ: number;
      rotationX: number;
      rotationY: number;
      rotationZ: number;
      scaleX: number;
      scaleY: number;
      scaleZ: number;
      // SỬA (phản hồi thật user, "Facing: Path/Original") — xem ghi chú đầy đủ ở CameraTransformInfo.pathFacing.
      pathFacing: "path" | "original";
      // SỬA (phản hồi thật user, "gắn cố định lên path") — xem ghi chú đầy đủ ở CameraTransformInfo.pathLocked.
      pathLocked: boolean;
    }
  ) => void;
  // Vị trí đường chân trời ước lượng cho ảnh này (0..1, 0=mép trên, 1=mép dưới) — xem depthToY2D/
  // y2DToDepth phía trên. Mặc định 0.5 (giữa ảnh) nếu chưa có dữ liệu (ảnh chưa "Dựng khối 3D" lần nào).
  horizonY?: number;
  // SỬA (phản hồi thật user: trang "3D Builder" độc lập cần nút "Export" chụp lại đúng khung nhìn 3D
  // hiện tại thành PNG) — báo ngược canvas thật (renderer.domElement) ra component cha ngay sau khi
  // dựng renderer xong, để cha tự gọi canvas.toDataURL() bất kỳ lúc nào muốn xuất ảnh (không cần
  // component này tự có nút Export riêng, giữ đúng vai trò "khung xem/chỉnh sửa", xuất ảnh là việc của
  // nơi gọi nó).
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
  // SỬA (phản hồi thật user ở "3D Builder": "cho hình người nhỏ hơn anh thấy to quá") — chiều cao mannequin
  // (đơn vị world, lưới 5x5) từng cố định 1.6 cho MỌI nơi gọi. Tuỳ chọn, mặc định vẫn 1.6 (giữ nguyên
  // Video từ ý tưởng/LightSphereModal không đổi gì) — "3D Builder" truyền riêng giá trị nhỏ hơn.
  characterHeightUnits?: number;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview": chọn góc máy -> xuất hiện vật thể camera
  // thật trong khung 3D (neo theo vị trí nhân vật đang chọn) + ảnh xem trước đúng góc camera đó ở panel
  // phải) — DOM node (không phải ref object) để mount renderer THỨ HAI (độc lập renderer chính, cùng
  // render chung 1 sceneRef, chỉ khác camera) hiển thị ảnh camera đang "quay" được. CỐ Ý nhận thẳng node
  // (qua useState ở nơi gọi, callback ref) thay vì RefObject — panel bên phải của 3D Builder ẨN/HIỆN hẳn
  // div này khỏi DOM khi chuyển qua lại giữa panel chung và panel "đang chọn 1 nhân vật" (xem
  // ThreeDBuilderClient.tsx), nếu dùng RefObject thì identity của object KHÔNG đổi nên effect bên dưới
  // (deps theo prop này) sẽ không bao giờ chạy lại khi div xuất hiện LẠI sau lần đầu — phải nhận trực
  // tiếp giá trị node để effect tự chạy lại đúng mỗi lần gắn/gỡ.
  cameraPreviewMountEl?: HTMLDivElement | null;
  // SỬA (phản hồi thật user: "khi chưa chọn camera... chưa hiển thị nhân vật, chỉ hiện khi khách chọn góc
  // camera") — báo ngược số lượng vật thể camera ĐANG CÓ trong cảnh lên component cha mỗi khi đổi (thêm ở
  // setCameraView, bớt khi xoá bằng phím Delete) — để cha biết CHÍNH XÁC lúc nào còn 0 camera (vd vừa xoá
  // camera DUY NHẤT) mà ẩn hẳn section "Camera preview" lại, tránh hiện ảnh preview CŨ (đứng yên, không
  // còn gắn với camera thật nào) mãi mãi sau khi camera đã bị xoá.
  onCamerasChanged?: (count: number) => void;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel đầy đủ kiểu TopView/Spline: dropdown chọn camera, đổi tên,
  // Transform Position/Rotation nhập số, Lens Focal length/Aspect ratio, nút "Control camera", Look-at) —
  // báo ngược DANH SÁCH đầy đủ camera đang có (id + tên) mỗi khi đổi (thêm/xoá/đổi tên) để panel bên phải
  // dựng dropdown chọn camera.
  onCamerasListChanged?: (cameras: { id: string; name: string; groupId?: string | null }[]) => void;
  // Báo ngược khi khách CHỌN/BỎ CHỌN 1 camera (tách riêng khỏi onCharacterSelect — camera không dùng
  // chung panel nhân vật) — để cha biết hiện panel Transform/Lens của đúng camera nào.
  onCameraSelect?: (id: string | null) => void;
  // Báo ngược TOÀN BỘ thông số camera ĐANG CHỌN mỗi khi đổi (chọn mới, kéo gizmo, hoặc sửa tay qua panel)
  // — panel đọc thẳng để hiện số LIVE, giống hệt onCharacterTransform nhưng thêm Lens + Look-at.
  onCameraTransform?: (id: string, t: CameraTransformInfo) => void;
  // Báo ngược lúc vào/thoát "Enter camera view" — panel bên phải cần biết để đổi nút "Enter camera view"
  // <-> "Exit camera view" + hiện banner "Camera view active" (xem ảnh mẫu panel đầy đủ).
  onCameraViewActiveChanged?: (active: boolean, id: string | null) => void;
  // SỬA (phản hồi thật user: "bấm lại nhân vật đang chuyển động thì hiện gizmo VÀ hiện thêm bảng thông số
  // Tốc độ/Trim/Mirror NỔI ngay cạnh nhân vật, kéo di chuyển được") — bảng nổi hiển thị/vị trí do CHÍNH
  // component này quản lý (cần toạ độ pixel LIVE bám theo nhân vật mỗi khung hình — xem loop() ở effect
  // dựng renderer phụ, dùng lại đúng khối chiếu world->màn hình đã có sẵn cho khối cầu xoay), nhưng GIÁ TRỊ
  // (speed/trim/mirror) vẫn do component CHA sở hữu (dùng CHUNG với panel Flair cố định ở sidebar trái —
  // xem ThreeDBuilderClient.tsx, applyMotion/motionParamsValue) — nhận controlled qua props, báo đổi ngược
  // qua callback, KHÔNG tự giữ state riêng để 2 nơi hiển thị không bao giờ lệch số nhau.
  motionPanelLabel?: string;
  motionPanelParams?: { speed: number; trimStart: number; trimEnd: number; mirror: boolean } | null;
  motionPanelMirrorAvailable?: boolean;
  onMotionPanelChange?: (next: Partial<{ speed: number; trimStart: number; trimEnd: number; mirror: boolean }>) => void;
  // SỬA (phản hồi thật user, gửi ảnh chụp panel Motions sidebar: "bảng điều khiển [bảng nổi] chưa có nút
  // dừng chuyển động") — nút "Dừng" trong bảng nổi gọi callback RIÊNG này thay vì tự ý gọi thẳng
  // setCharacterMotion(url, null) nội bộ, vì dừng động tác còn cần cha cập nhật activeMotionByChar/
  // motionParams (y hệt nút "Dừng" đã có sẵn ở sidebar trái — xem handleMotionPanelStop bên
  // ThreeDBuilderClient.tsx) — component này không tự giữ 2 state đó, phải báo ngược lên cha.
  onMotionPanelStop?: () => void;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Apply to / Select target / Select from viewport"
  // của topview.ai — "hãy làm 2 cái này") — báo ngược lên cha khi path được CHỌN/BỎ CHỌN (xem
  // selectWholePath/deselectWholePath) để cha biết hiện/ẩn panel "Apply to" bên phải, tương tự hẳn
  // onCharacterSelect ở trên nhưng dành riêng cho path (không dùng chung panel nhân vật).
  // SỬA (nhiều path) — giờ báo ĐÚNG id path được chọn (null = bỏ chọn hết), thay cho boolean cũ (chỉ đủ
  // phân biệt "có 1 path đang chọn hay không" khi toàn hệ thống chỉ có 1 path duy nhất).
  onPathSelect?: (pathId: string | null) => void;
  // Báo ngược URL nhân vật ĐANG được gán làm "đích" của path ĐANG CHỌN (null = chưa gán) mỗi khi đổi — qua
  // dropdown "Select target" (setPathTarget) HOẶC bấm trực tiếp trong khung 3D (enterPathTargetPickMode) —
  // panel bên phải đọc để hiện đúng lựa chọn hiện tại trong dropdown.
  onPathTargetChange?: (characterUrl: string | null) => void;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Transform" kiểu topview.ai — "làm thông số của
  // path") — báo ngược Position (= centroid hiện tại)/Rotation/Scale LŨY KẾ của path ĐANG CHỌN lên panel
  // "Transform" bên cha, cùng tinh thần onCharacterTransform/onCameraTransform ở trên nhưng path không có
  // 1 Object3D .position/.rotation/.scale thật (chỉ là mảng điểm tuyệt đối) nên các giá trị này tự tính/
  // theo dõi riêng trong component (xem PathState.transform/reportPathTransform).
  onPathTransformChange?: (t: PathTransformInfo) => void;
  // SỬA (nhiều path) — báo ngược TOÀN BỘ danh sách path hiện có (id + tên hiển thị "Path N") mỗi khi có
  // path được tạo/xoá, để panel bên cha vẽ được list "Paths đã vẽ" (chọn/xoá từng path) — cùng tinh thần
  // mọi callback onXxxChange khác trong file này (con báo lên, cha chỉ lưu lại render, không polling).
  // SỬA (phản hồi thật user, gửi ảnh mẫu topview.ai: "khi đã chọn nhân vật vào path thì xuất hiện ô path"
  // — khung timeline bên cha cần biết path NÀO đang gán cho nhân vật NÀO để vẽ thêm 1 hàng "Path" riêng
  // (giống hàng Motion) — thêm targetUrl vào payload, báo lại mỗi khi path được gán/bỏ gán đích (xem
  // reportPathList, giờ gọi thêm trong setPathTarget), không chỉ lúc tạo/xoá path như trước.
  onPathListChange?: (paths: { id: string; name: string; targetUrl: string | null; secondaryTargetUrls: string[] }[]) => void;
  // SỬA (phản hồi thật user: "lưu dáng tay lại bằng code, đặt tên, gọi lại bằng tên") — báo ngược TOÀN
  // BỘ danh sách tên dáng tay đã lưu mỗi khi có dáng mới được lưu/xoá, cùng tinh thần onPathListChange
  // ở trên — dáng KHÔNG gắn với 1 nhân vật cụ thể (lưu quaternion khớp, áp được cho bất kỳ nhân vật nào
  // dùng chung bộ khung xương này), nên chỉ cần 1 danh sách tên duy nhất, không cần theo characterUrl.
  onCustomPoseListChange?: (names: string[]) => void;
  // SỬA (phản hồi thật user: "nút sáng lên khi đang chỉnh, mờ hơn khi xong" — nút BẬT/TẮT giờ nổi NGAY
  // trong khung 3D (góc trên-trái), tự quản lý bên trong component này — báo ngược lên cha ĐANG bật/tắt
  // để cha quyết định hiện/ẩn phần "Lưu dáng"/danh sách dáng đã lưu bên panel phải, không cần cha tự giữ
  // nút bấm nào nữa (tránh 2 nút trùng chức năng ở 2 chỗ khác nhau).
  onPoseEditChange?: (active: boolean) => void;
  // SỬA (phản hồi thật user: "khi áp dụng đèn bóng không đúng theo trong ánh sáng" — modal "Thiết lập
  // ánh sáng mới" (LightSphereModal) trước đây CHỈ lưu vào state `lightSettings` ở component cha, KHÔNG
  // hề truyền xuống đây — đèn/bóng thật trong khung 3D vẫn luôn cố định vị trí (1,3,2) mặc định bất kể
  // modal "Áp dụng" gì, nên bóng không bao giờ khớp hướng đèn khách vừa chỉnh. Prop mới này nhận ĐÚNG
  // mảng settings đó (kiểu lặp lại LightSettings từ LightSphereModal.tsx — khai riêng ở đây, KHÔNG import
  // thẳng từ components/story-video để tránh phụ thuộc chéo 2 thư mục không liên quan) — null/rỗng =
  // chưa chỉnh gì, giữ NGUYÊN đèn mặc định cũ (không đổi hành vi với khách chưa mở modal bao giờ).
  lightSettings?: { azimuth: number; elevation: number; color: string; brightness: number; spread: number }[] | null;
};

export type PathTransformInfo = {
  positionX: number;
  positionY: number;
  positionZ: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
};

// SỬA (nhiều path) — gói TOÀN BỘ dữ liệu riêng của 1 path vào đây (trước đây là ~6 ref module-level rời
// rạc, giả định chỉ có đúng 1 path tồn tại) — pathsRef giờ giữ 1 Map<id, PathState>, mỗi path độc lập hoàn
// toàn với các path khác (điểm/hình vẽ/transform/đích riêng), cho phép vẽ không giới hạn số path.
type PathState = {
  id: string;
  name: string;
  points: THREE.Vector3[];
  group: THREE.Group | null;
  transform: { rotationX: number; rotationY: number; rotationZ: number; scaleX: number; scaleY: number; scaleZ: number };
  targetUrl: string | null;
  // SỬA (phản hồi thật user: "1 path cho phép gán nhiều đích cùng lúc" — xác nhận qua chat, sau khi hỏi
  // "giữ nguyên mỗi path 1 đích hay đổi sang nhiều đích") — targetUrl vẫn là đích CHÍNH (giữ NGUYÊN mọi
  // hành vi cũ: gắn cố định/lock-to-path, kéo tay cầm path thì đích chính di chuyển theo điểm đầu, v.v. —
  // không đụng vào bất kỳ chỗ nào đọc path.targetUrl có sẵn). secondaryTargetUrls là danh sách nhân vật/
  // camera KHÁC cùng ĐI DỌC path này khi Play/scrub timeline (seekPathMotion/updatePathAnimation), nhưng
  // KHÔNG có hành vi lock-to-path/snap-điểm-đầu như đích chính — đơn giản hơn, đủ cho nhu cầu "nhiều người
  // cùng đi 1 đường". Mỗi url (chính lẫn phụ) có hàng "Path" + pill "Path walk" RIÊNG trên timeline, vì
  // pathRangeByChar ở ThreeDBuilderClient.tsx vốn đã đánh theo characterUrl, không theo pathId.
  secondaryTargetUrls: string[];
};

// SỬA (phản hồi thật user: "kéo tay nhân vật tới 1 toạ độ, cánh tay tự uốn theo" — pose tay bằng IK) — gói
// mọi dữ liệu cần để giải IK + kéo-thả cho ĐÚNG 1 cánh tay (trái HOẶC phải) của 1 nhân vật — xem buildLimbIK.
// SỬA (phản hồi thật user: "tiếp tục làm khớp chân") — dù tên vẫn gọi "Arm", type này giờ DÙNG CHUNG cho cả
// chân (đùi/cẳng chân/bàn chân) — chuỗi 2 khớp nào cũng có cùng hình dạng dữ liệu (effector + 2 link + đích
// giả + pole giả + 2 quả cầu bấm/kéo), không cần type riêng cho chân — xem buildLimbIK/solveArmIK.
type ArmIKEntry = {
  effectorBone: THREE.Bone; // khớp Palm.L/.R (bàn tay — điểm cuối chuỗi)
  linkBones: THREE.Bone[]; // [LowerArm, UpperArm] — thứ tự solveArmIK yêu cầu: gần effector nhất trước
  targetDummy: THREE.Object3D; // "khớp đích" giả, kéo bằng TransformControls — Object3D thường, KHÔNG
  // nằm trong skeleton.bones (xem ghi chú đầy đủ ở buildArmIK: push vào skeleton.bones/boneInverses từng
  // làm hỏng skinning của MỌI nhân vật khi có từ 2 trở lên, đã bỏ hẳn cách đó).
  handleMesh: THREE.Mesh; // quả cầu nhìn thấy được tại vị trí targetDummy, dùng để bấm/kéo
  // SỬA (phản hồi thật user: "tạo thêm 1 điểm khuỷu tay được không" — CCD gốc chỉ quan tâm bàn tay chạm
  // đích, hướng BẺ khuỷu tay ra sao là "tuỳ" thuật toán, dễ ngả sai hướng/giật bất ngờ giữa các lần kéo vì
  // không có gì neo hướng đó lại) — điểm "pole target" riêng, KHÔNG tham gia CCD như targetDummy, chỉ dùng
  // để XOAY THÊM bắp tay quanh trục vai→tay sau khi CCD hội tụ, ép khuỷu tay bẻ về phía điểm này (xem
  // solveArmIK) — kéo poleDummy không đổi vị trí bàn tay, chỉ đổi hướng khuỷu.
  poleDummy: THREE.Object3D;
  poleHandleMesh: THREE.Mesh; // quả cầu (màu khác hẳn handleMesh) tại vị trí poleDummy, dùng để bấm/kéo
  // THÊM (tính năng "tạo dáng từ ảnh" — xem applyEstimatedPose/setLimbAnglePose) — dáng bind-pose GỐC của
  // 2 xương trong linkBones, chụp NGAY lúc buildLimbIK chạy (trước khi IK/pose nào từng áp), cùng tinh
  // thần bindQuat của BodyJointRig/FingerSegment. rootRelativeBindQuat quy đổi bindQuat đó về không gian
  // CỤC BỘ của nhân vật (gốc = group cha, KHÔNG tính rotation hiện tại của group — xem ghi chú đầy đủ ở
  // setLimbAnglePose) — đo bằng getWorldQuaternion() tại thời điểm bind rồi trừ ngược rotation group ra,
  // KHÔNG dò theo tên xương cha (Shoulder/Abdomen/Torso...) như buildBodyJointRig làm cho Hips→Spine, vì
  // tên các xương trung gian giữa Hips và vai/háng khác nhau tuỳ rig (man.glb có Abdomen/Torso/Shoulder,
  // Mixamo có Spine/Spine1/Spine2/LeftShoulder...) — đi qua scene graph thật (getWorldQuaternion) cho
  // cùng 1 kết quả toán học y hệt cách buildBodyJointRig tích luỹ bằng tên, nhưng không phụ thuộc biết
  // trước tên bất kỳ xương trung gian nào, nên dùng được cho MỌI rig mà không cần thêm danh sách tên mới.
  upperBindQuat: THREE.Quaternion;
  upperRootRelativeBindQuat: THREE.Quaternion;
  lowerBindQuat: THREE.Quaternion;
  lowerRootRelativeBindQuat: THREE.Quaternion;
  // THÊM (khớp cổ chân — xem setLimbAnglePose) — bind-pose của CHÍNH effectorBone (bàn chân/bàn tay), cùng
  // kỹ thuật upper/lowerBindQuat ở trên.
  effectorBindQuat: THREE.Quaternion;
  effectorRootRelativeBindQuat: THREE.Quaternion;
};

// SỬA (phản hồi thật user: "làm thêm khớp ngón tay" — hiện tại không chỉnh cho bàn tay nắm được) — mỗi
// đốt ngón tay (3 đốt × 5 ngón = tối đa 15/tay) không cần IK/pole như tay/chân (không ai kéo-thả từng đốt
// ngón tay cả) — chỉ cần 1 thanh trượt "độ nắm" (0 = xoè, 1 = nắm chặt) nội suy GÓC xoay cộng dồn lên trên
// dáng bind-pose GỐC của từng đốt — xem buildFingerRig/setHandGrip. bindQuat chụp NGAY lúc build (trước
// khi grip nào từng áp), curlAngle là góc xoay quanh trục Z cục bộ lúc grip=1 (đo thật bằng phép tính
// vector — xem ghi chú đầy đủ ở setHandGrip, lần đầu đoán nhầm trục X khiến ngón tay cong ngược ra sau),
// khác nhau giữa ngón cái và 4 ngón còn lại vì ngón cái gắn lệch hẳn hướng so với bàn tay.
type FingerSegment = {
  bone: THREE.Bone;
  bindQuat: THREE.Quaternion;
  curlAngle: number;
  // SỬA (phản hồi thật user: "các ngón tay đang co gập về phía ngón cái") — hướng (quaternion) của đốt này
  // SO VỚI xương bàn tay (Hand, gốc chung của mọi ngón), chụp lúc bind-pose, dùng để quy đổi 1 trục xoay
  // DUY NHẤT dùng chung cho cả bàn tay (xem flexionAxisHandLocal/setHandGrip) về đúng không gian cục bộ của
  // riêng đốt này — KHÔNG dùng world quaternion vì cánh tay có thể đang bị xoay bởi IK, muốn trục nắm tay
  // luôn "dính" theo đúng hướng bàn tay bất kể tay đang giơ kiểu gì.
  handRelativeBindQuat: THREE.Quaternion;
};

// SỬA (phản hồi thật user: "làm tiếp khớp hông và khớp cổ") — 1 khớp thân (Hips hoặc Neck) điều khiển bằng
// 3 thanh trượt độc lập (lean/bend/twist), dùng ĐÚNG 1 kỹ thuật đã verify hoạt động tốt cho ngón tay: định
// nghĩa 3 trục xoay (phải/lên/trước) trong không gian CỤC BỘ của xương GỐC (Hips — không có xương cha nào
// khác trong skeleton, chỉ parent trực tiếp vào group nhân vật), rồi quy đổi (liên hợp quaternion) về đúng
// không gian cục bộ của khớp ĐANG xét qua `rootRelativeBindQuat` (với Hips thì = bindQuat của chính nó; với
// Neck thì = tích luỹ Hips*Spine*Spine1*Spine2*Neck lúc bind-pose) — đảm bảo "nghiêng trái/phải" luôn đúng
// theo hướng nhân vật đang xoay mặt (facing), không phụ thuộc trục cục bộ riêng (có thể lệch) của từng
// xương, giống hệt lý do dùng handRelativeBindQuat cho ngón tay.
type BodyJointRig = {
  bone: THREE.Bone;
  bindQuat: THREE.Quaternion;
  rootRelativeBindQuat: THREE.Quaternion;
};

export type CameraTransformInfo = {
  worldX: number;
  worldY: number;
  worldZ: number;
  rotationXDeg: number;
  rotationYDeg: number;
  rotationZDeg: number;
  focalLengthMm: number;
  aspect: number;
  hasLookAt: boolean;
  lookAtX: number;
  lookAtY: number;
  lookAtZ: number;
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select target"/"Select from
  // viewport" thay vì chỉ gõ tay X/Y/Z) — url nhân vật ĐANG là đích Look-at (null = "Free point", đang
  // nhắm 1 toạ độ tự do qua lookAtX/Y/Z như trước) — để panel biết hiện đúng lựa chọn trong dropdown.
  lookAtTargetUrl: string | null;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Facing: Path/Original" — "khi đã chọn nhân vật hay camera
  // đứng trên path rồi làm chức năng path và original") — "path" = tự xoay theo hướng tiếp tuyến của path
  // ngay lúc được đặt vào điểm đầu (qua setPathTarget/"Select target"/"Select from viewport"); "original" =
  // giữ nguyên hướng xoay đang có, chỉ dời vị trí. Lưu trong userData.pathFacing (xem setPathFacing).
  pathFacing: "path" | "original";
  // SỬA (phản hồi thật user: "gắn cố định lên path — 1 nút bên cạnh nút Path, chỉ khi nhấn mới kéo ra
  // được") — true (mặc định) = kéo tay cầm RIÊNG của vật thể xong buông tay thì tự bật lại về đúng điểm
  // đầu path + facing đã chọn (xem setPathLocked + "dragging-changed" của transformControls); false = mở
  // khoá, kéo xong giữ nguyên như bình thường.
  pathLocked: boolean;
};

// SỬA (phản hồi thật user, gửi ảnh mẫu panel đồ vật: "Place on object"/"Place on ground"/"Delete prop") —
// "Đặt xuống sàn" + "Xoá đồ vật" làm được thẳng từ component cha (chỉ cần đổi state characters, không cần
// biết gì về Three.js bên trong) nên không cần thêm gì ở đây. Riêng "Đặt lên vật khác" (snap lên bề mặt
// vật thể NGAY BÊN DƯỚI, vd ghế đặt lên bàn) cần dò bounding box thật của các group khác trong scene —
// việc CHỈ component này làm được (cha không có quyền truy cập Three.js scene). Expose qua ref
// (forwardRef + useImperativeHandle, hướng điều khiển NGƯỢC LẠI — cha gọi lệnh xuống con — khác hẳn mọi
// callback onCharacter... khác trong file này, vốn luôn chỉ báo TỪ con LÊN cha) thay vì thêm 1 field
// "request" kiểu polling, cho rõ ràng là lệnh tức thời, gọi 1 lần xong luôn.
// SỬA (phản hồi thật user, gửi ảnh mẫu panel "Cameras": "Current view/Front medium/Front close-up/...") —
// đặt thẳng góc camera xem trước (orbit quanh INSPECT_TARGET — xem updateCamera/resetView) theo đúng 1
// trong các góc máy quay quen thuộc (góc trước/sau/cạnh, gần/vừa/xa) — dùng CHUNG ref azimuth/pitch/
// distance đã có (inspectAzimuthRef/inspectPitchRef/inspectDistanceRef), chỉ đặt giá trị thẳng vào thay
// vì tính dần theo chuột kéo như trước — đơn giản hơn hẳn pivot công thức "đặt lên vật khác" phía trên.
export type LocationPositionStage3DHandle = {
  // SỬA (phản hồi thật user: gửi video tham khảo topview.ai) — thay placeOnObjectBelow (tự dò vật chồng
  // lấn bên dưới) bằng chế độ CHỜ BẤM: gọi hàm này rồi bấm TRÚNG 1 vật trong khung 3D để chọn đích — xem
  // enterPlaceOnObjectPickMode/handlePointerDown/placeOnObjectAt.
  enterPlaceOnObjectPickMode: (characterUrl: string) => void;
  // SỬA (phản hồi thật user: "hiển thị tất cả các camera đã chọn") — mỗi lần gọi giờ THÊM 1 vật thể
  // camera mới vào cảnh thay vì đè lên vật cũ (xem setCameraView/buildCameraObjectGroup) — label tuỳ
  // chọn để đặt tên đúng theo preset đã bấm (vd "Front close-up"), hiện sau này nếu có panel camera riêng.
  // SỬA (thêm preset "Dutch angle") — rollRad tuỳ chọn (mặc định 0, không đổi hành vi preset cũ) — góc
  // nghiêng quanh trục ngắm, tạo hiệu ứng "Dutch angle" đặc trưng (đường chân trời bị nghiêng).
  setCameraView: (azimuthRad: number, pitchRad: number, distance: number, label?: string, rollRad?: number) => void;
  // SỬA (phản hồi thật user, gửi ảnh mẫu tab "Camera moves") — chạy hoạt ảnh chuyển động camera (tilt-up/
  // tilt-down/pan-left/pan-right/crane-up/crane-down/dolly-in/static) SỐNG trong khung 3D, trên camera
  // ĐANG CHỌN hoặc camera mới đặt gần nhất nếu chưa chọn — xem playCameraMove.
  playCameraMove: (moveType: string) => void;
  // THÊM (phản hồi thật user: "camera tiến vào quanh cô gái quay 1 vòng rồi chuyển sang người đàn ông" —
  // chạy NHIỀU bước liên tiếp, có cả orbit quanh 1 nhân vật + cắt cảnh sang nhân vật khác — xem
  // playCameraSequence/playCameraOrbit/playCameraCutTo). targetUrl bắt buộc cho type "orbit"/"cut-to",
  // không cần cho 8 type đơn cũ (tilt/pan/crane/dolly/static).
  // THÊM (phản hồi thật user: "làm thật chức năng Timeline" — cần biết ĐÃ CHẠY TRÊN camera nào + điểm xuất
  // phát thật để ghi thành 1 "dải" trên track Transform, xem setCameraSequenceAtTime) — trả về null nếu
  // không tìm thấy camera nào để chạy (không nên xảy ra sau khi playCameraSequenceWhenReady đã tự đảm bảo
  // có camera, nhưng vẫn khai báo khả năng null cho đúng thực tế).
  // SỬA (phản hồi thật user, prompt điện ảnh thật có timing riêng từng giai đoạn: "0-4 giây"/"4-11
  // giây"... — "20 giây" tổng) — thêm `durationSeconds` tuỳ chọn mỗi bước (AI/khách chỉ định rõ số giây
  // thật, không dùng mặc định cố định nữa khi có khai báo — xem getCameraStepDurationSec).
  // SỬA (phản hồi thật user: "quay cô gái từ ngực trở lên" — thêm `framing` tuỳ chọn mỗi bước "orbit":
  // "full" (toàn thân, mặc định) hoặc "upper" (cận ngực/mặt) — xem resolveOrbitFraming).
  playCameraSequence: (
    steps: { type: string; targetUrl?: string; durationSeconds?: number; framing?: "full" | "upper" }[]
  ) => Promise<{ cameraId: string; startPos: { x: number; y: number; z: number }; startQuat: { x: number; y: number; z: number; w: number } } | null>;
  // Bản "chờ sẵn sàng" của playCameraSequence — chờ MỌI targetUrl trong chuỗi tải model xong trước khi
  // chạy, tránh orbit/cut-to bỏ qua lặng lẽ nếu gọi ngay sau khi vừa addCharacterAt.
  playCameraSequenceWhenReady: (
    steps: { type: string; targetUrl?: string; durationSeconds?: number; framing?: "full" | "upper" }[]
  ) => Promise<{ cameraId: string; startPos: { x: number; y: number; z: number }; startQuat: { x: number; y: number; z: number; w: number } } | null>;
  // THÊM (phản hồi thật user: "làm thật Timeline", kéo playhead phải thấy camera di chuyển đúng quỹ đạo) —
  // đặt camera THẲNG vào đúng tư thế tại mốc giây `elapsedSeconds` trong chuỗi đã ghi lại, KHÔNG chạy
  // animation (set 1 lần, xem computeCameraSequenceStateAtTime) — dùng khi scrub timeline.
  setCameraSequenceAtTime: (
    cameraId: string,
    startPos: { x: number; y: number; z: number },
    startQuat: { x: number; y: number; z: number; w: number },
    steps: { type: string; targetUrl?: string; durationSeconds?: number; framing?: "full" | "upper" }[],
    elapsedSeconds: number
  ) => void;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel đầy đủ: dropdown chọn camera + Transform + Lens + Control
  // camera + Look-at) — chọn 1 camera theo ĐÚNG id (từ dropdown bên panel, khác hẳn bấm trực tiếp trong
  // khung 3D nhưng dùng chung cơ chế chọn bên dưới).
  selectCameraById: (id: string) => void;
  renameCamera: (id: string, name: string) => void;
  // Sửa tay qua panel (Position/Rotation) — field nào không truyền thì giữ nguyên giá trị cũ. Nếu camera
  // đang có Look-at, đổi Position xong sẽ TỰ ĐỘNG xoay lại để tiếp tục nhắm đúng điểm đó (giữ Rotation
  // field disabled/chỉ đọc bên panel trong trường hợp này — xem CameraTransformInfo.hasLookAt).
  setCameraTransform: (
    id: string,
    t: Partial<{ worldX: number; worldY: number; worldZ: number; rotationXDeg: number; rotationYDeg: number; rotationZDeg: number }>
  ) => void;
  setCameraLens: (id: string, lens: Partial<{ focalLengthMm: number; aspect: number }>) => void;
  // point=null nghĩa là BỎ Look-at (trả về xoay tự do bằng tay qua Rotation X/Y/Z như trước).
  setCameraLookAt: (id: string, point: { x: number; y: number; z: number } | null) => void;
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select target" dropdown) —
  // nhắm camera vào vị trí HIỆN TẠI của 1 nhân vật/camera khác (theo url) — targetUrl=null chuyển về
  // "Free point" (giữ nguyên toạ độ lookAt hiện có, chỉ bỏ ràng buộc theo nhân vật).
  setCameraLookAtTarget: (id: string, targetUrl: string | null) => void;
  // "Select from viewport" của panel Look-at — bấm nút này rồi bấm TRÚNG 1 nhân vật/camera khác trong
  // khung 3D để chọn làm đích Look-at, cùng pattern enterPathTargetPickMode.
  enterCameraLookAtTargetPickMode: (cameraId: string) => void;
  // SỬA (phản hồi thật user: "gộp nhân vật" giờ cho gộp CẢ camera) — gán/xoá groupId của 1 camera (camera
  // không có mảng state riêng ở cha như characters[].groupId nên set THẲNG qua đây — xem setCameraGroupId).
  // null = tách khỏi mọi nhóm. Cha (ThreeDBuilderClient.tsx) gọi hàm này cho vế camera của mọi cặp gộp/tách,
  // song song với setCharacters(...) cho vế nhân vật (nếu có) — xem toggleGroupMember/leaveGroup mới.
  setCameraGroupId: (id: string, groupId: string | null) => void;
  // "Control camera" — khi đang "Enter camera view", bật cái này cho phép kéo chuột/lăn chuột xoay/zoom
  // TRỰC TIẾP camera đang xem (mặc định bị khoá hẳn orbit tự do trong lúc xem qua camera — xem updateCamera).
  setControlCameraActive: (active: boolean) => void;
  // Nút "Enter camera view"/"Exit camera view" trong panel bên phải (ngoài overlay nổi sẵn có trong khung
  // 3D) — enterCameraViewById CHỌN LUÔN camera đó trước khi vào view, gộp 2 bước làm 1.
  enterCameraViewById: (id: string) => void;
  exitCameraView: () => void;
  // SỬA (phản hồi thật user: "xây dựng tính năng Motions", sau đó thêm panel kiểu "Flair" của Mixamo:
  // Trim/Tốc độ/Mirror) — phát 1 animation clip (vd "Walking") lặp lại cho ĐÚNG nhân vật theo characterUrl;
  // clipName=null = dừng hẳn, trở về dáng đứng mặc định (bind pose). opts tuỳ chọn: speed (timeScale, mặc
  // định 1), trimStart/trimEnd (cắt đoạn phát, phân số 0..1 trên tổng thời lượng clip, mặc định 0..1 = phát
  // hết), mirror (true = phát bản lật trái-phải nếu model có, xem getCharacterMirrorAvailable).
  setCharacterMotion: (
    characterUrl: string,
    clipName: string | null,
    opts?: { speed?: number; trimStart?: number; trimEnd?: number; mirror?: boolean }
  ) => void;
  // Bản "chờ sẵn sàng" của setCharacterMotion — dùng khi vừa addCharacterAt 1 nhân vật MỚI (model .glb
  // tải bất đồng bộ, chưa chắc đã sẵn sàng ngay khung hình kế tiếp), xem ghi chú đầy đủ ở khai báo hàm.
  setCharacterMotionWhenReady: (
    characterUrl: string,
    clipName: string | null,
    opts?: { speed?: number; trimStart?: number; trimEnd?: number; mirror?: boolean }
  ) => void;
  // Trả về danh sách tên clip model .glb của nhân vật này THẬT SỰ có (rỗng nếu model không có animation
  // nào) — panel "Motions" bên cha gọi để biết nên hiện nút động tác nào, không đoán trước theo modelUrl.
  getCharacterMotionNames: (characterUrl: string) => string[];
  // Model của nhân vật này có bản Mirror đi kèm không — panel "Motions" dùng để ẩn/hiện toggle Mirror.
  getCharacterMirrorAvailable: (characterUrl: string) => boolean;
  // THÊM (tính năng "Video → 3D Animation", RGB MoCap/GEM-X — xem kế hoạch Phase 1) — tải 1 file .glb
  // chứa ĐÚNG 1 animation clip (đã retarget sẵn sang rig Mixamo bằng script Blender riêng, xem
  // scripts/mocap-retarget-to-glb.py), thêm clip đó vào ĐÚNG motionMixersRef entry của nhân vật này (không
  // tạo mixer/hệ thống song song — tái dùng y hệt setCharacterMotion để có crossfade/speed/trim miễn phí),
  // rồi phát ngay. Ném lỗi nếu nhân vật chưa có mixer (model chưa tải xong) hoặc GLB không có animation nào.
  applyMocapAnimation: (characterUrl: string, glbUrl: string) => Promise<void>;
  // Bản "chờ sẵn sàng" của applyMocapAnimation — dùng khi khách vừa addCharacter 1 nhân vật MỚI trong
  // bảng gán nhiều người (xem kế hoạch Phase 3): model .glb tải bất đồng bộ, chưa chắc có mixer ngay khung
  // hình kế tiếp — copy đúng khung poll của applyEstimatedPoseWhenReady/setCharacterMotionWhenReady.
  applyMocapAnimationWhenReady: (characterUrl: string, glbUrl: string) => void;
  // Xuất nhân vật hiện tại (mesh + skeleton + MỌI clip đã áp) thành 1 file .glb để tải lên lại sau này —
  // xem ghi chú đầy đủ ở khai báo hàm. null = nhân vật chưa sẵn sàng/không tìm thấy trong cảnh.
  exportCharacterGlb: (characterUrl: string) => Promise<Blob | null>;
  // SỬA (phản hồi thật user: kéo thanh trượt thời gian, nhân vật phải dừng khi ra khỏi khoảng động tác) —
  // ghim action đang chạy của nhân vật vào đúng mốc giây timeInClipS (tính từ lúc clip bắt đầu), dùng khi
  // scrub playhead trên timeline — xem seekCharacterMotion.
  seekCharacterMotion: (characterUrl: string, timeInClipS: number) => void;
  // SỬA (phản hồi thật user: panel "Apply to" kiểu topview.ai — "hãy làm 2 cái này") — gán nhân vật ĐÍCH
  // cho path đang chọn theo ĐÚNG url (từ dropdown "Select target" bên panel phải) — null = bỏ gán. Lúc
  // Save, path sẽ ưu tiên áp dụng cho đích này (nếu có) thay vì nhân vật đang gắn gizmo lúc đó (xem
  // savePathMode).
  // SỬA (nhiều path) — pathId: ĐÚNG path nào đang được gán đích (trước đây ngầm hiểu luôn là "path duy
  // nhất đang tồn tại").
  setPathTarget: (pathId: string, characterUrl: string | null) => void;
  // SỬA (phản hồi thật user, video mẫu topview.ai: dialog "Render preview") — chụp 1 ảnh tĩnh THẬT từ
  // camera cameraId tại kích thước widthPx×heightPx, trả về data URL PNG (null nếu không tìm thấy camera).
  renderCameraSnapshot: (cameraId: string, widthPx: number, heightPx: number) => string | null;
  // SỬA (phản hồi thật user: "có" — xuất Video trong dialog "Render preview") — 3 hàm dùng CHUNG cho 1
  // lượt ghi video (begin 1 lần -> renderFrame NHIỀU lần, mỗi khung hình -> end 1 lần dọn dẹp) — xem
  // ghi chú đầy đủ ở videoCaptureRef. beginVideoCapture trả về canvas để cha gọi .captureStream() cho
  // MediaRecorder; null nếu không tìm thấy camera.
  beginVideoCapture: (cameraId: string, widthPx: number, heightPx: number) => HTMLCanvasElement | null;
  renderVideoCaptureFrame: (cameraId: string) => void;
  endVideoCapture: () => void;
  // SỬA (phản hồi thật user: "1 path cho phép gán nhiều đích cùng lúc") — thêm/bớt 1 nhân vật/camera KHÁC
  // cùng đi dọc path này (ngoài đích chính targetUrl) — xem addPathSecondaryTarget/removePathSecondaryTarget.
  addPathSecondaryTarget: (pathId: string, characterUrl: string) => void;
  removePathSecondaryTarget: (pathId: string, characterUrl: string) => void;
  // "Select from viewport" — bật chế độ "cú bấm TIẾP THEO trong khung 3D trúng nhân vật nào thì gán nhân
  // vật đó làm đích" (xem pathTargetPickModeRef trong handlePointerDown), thay vì chọn qua dropdown. pathId
  // (nhiều path) — path nào đang chờ gán đích.
  enterPathTargetPickMode: (pathId: string) => void;
  // SỬA (phản hồi thật user, "Facing: Path/Original") — đổi chế độ xoay mặt của 1 nhân vật/camera khi
  // đứng trên path (xem ghi chú đầy đủ ở hàm setPathFacing/CameraTransformInfo.pathFacing).
  setPathFacing: (id: string, facing: "path" | "original") => void;
  // SỬA (phản hồi thật user: "gắn cố định lên path, 1 nút bên cạnh nút Path mới kéo ra được") — xem ghi
  // chú đầy đủ ở hàm setPathLocked/CameraTransformInfo.pathLocked.
  setPathLocked: (id: string, locked: boolean) => void;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Transform" kiểu topview.ai — "làm thông số của
  // path") — sửa tay qua panel (gõ số Position/Rotation/Scale), y hệt setCameraTransform — field nào
  // không truyền thì giữ nguyên giá trị cũ.
  setPathTransform: (
    pathId: string,
    t: Partial<{
      positionX: number;
      positionY: number;
      positionZ: number;
      rotationXDeg: number;
      rotationYDeg: number;
      rotationZDeg: number;
      scaleX: number;
      scaleY: number;
      scaleZ: number;
    }>
  ) => void;
  // SỬA (nhiều path) — chọn/bỏ chọn 1 path THEO ĐÚNG id từ xa (list "Paths đã vẽ" bên panel phải), không
  // cần bấm trực tiếp trong khung 3D — cùng tinh thần selectCameraById.
  selectPathById: (id: string | null) => void;
  // Xoá hẳn 1 path theo id (nút "✕" trong list) — dọn scene + gỡ gizmo nếu path đó đang chọn/đang sửa,
  // cùng logic disposal đã có sẵn ở nhánh Delete/Backspace trong handlePointerDown/useEffect phím tắt.
  deletePathById: (id: string) => void;
  // THÊM (user: "làm nhân bản path và props") — Nhân bản 1 path theo id, trả về id path mới (hoặc null
  // nếu path nguồn không tồn tại/chưa có điểm nào) để nơi gọi tiện tự chọn path mới luôn, xem
  // duplicatePathById.
  duplicatePathById: (id: string) => string | null;
  // SỬA (phản hồi thật user: "hãy làm chức năng di chuyển trên path") — bật/tắt animation đi-dọc-path cho
  // MỌI path đã gán đích (targetUrl) — gọi từ nút Play animation/Timeline ở ThreeDBuilderClient, xem ghi
  // chú đầy đủ ở setPathPlaybackActive.
  setPathPlaybackActive: (play: boolean) => void;
  // SỬA (phản hồi thật user: nối pill "Path walk" với playhead timeline) — ghim vị trí nhân vật/camera dọc
  // path tại ĐÚNG phân số timeInRangeS/durationS — xem seekPathMotion.
  seekPathMotion: (characterUrl: string, timeInRangeS: number, durationS: number) => void;
  // SỬA (phản hồi thật user: "kéo tay nhân vật tới 1 toạ độ, cánh tay tự uốn theo, lưu lại đặt tên, gọi
  // lại bằng tên") — bật/tắt chế độ "chỉnh dáng tay" cho ĐÚNG 1 nhân vật (hiện/ẩn 2 quả cầu tay cầm IK
  // trái/phải ngay trong khung 3D) — tự dừng hẳn animation clip đang phát (nếu có) khi bật, vì mixer sẽ
  // ghi đè mất góc xoay khớp tay chỉnh tay bằng tay mỗi khung hình nếu còn clip nào đang chạy.
  enterHandPoseMode: (characterUrl: string) => void;
  exitHandPoseMode: () => void;
  // Lưu NGUYÊN dáng tay (cả 2 bên) hiện tại của nhân vật này, đặt tên — dáng không gắn riêng nhân vật nào,
  // áp được cho bất kỳ nhân vật nào dùng chung bộ khung xương (xem applyCustomPose).
  saveCurrentPoseAs: (characterUrl: string, name: string) => void;
  // Áp 1 dáng đã lưu lên ĐÚNG nhân vật này — tự dừng clip đang phát trước, cùng lý do enterHandPoseMode.
  applyCustomPose: (characterUrl: string, name: string) => void;
  deleteCustomPose: (name: string) => void;
  // SỬA (phản hồi thật user: "tiếp tục làm tiếp thư viện dáng") — áp THẲNG 1 bộ pose_data (đọc từ database
  // qua /api/poses, xem lib/custom-poses.ts) lên ĐÚNG nhân vật này — khác applyCustomPose ở chỗ KHÔNG cần
  // dáng đó đã có sẵn trong customPosesRef (bộ nhớ phiên làm việc) trước, dùng cho "Thư viện dáng" (panel
  // bên phải, nguồn dáng admin lưu sẵn — khác hẳn danh sách "Lưu dáng" cá nhân/phiên làm việc bên Motions).
  applyPoseData: (characterUrl: string, poseData: Record<string, [number, number, number, number]>) => void;
  // SỬA (lỗi thật user phát hiện: "nhân bản" 1 nhân vật đã tạo dáng bằng ảnh/SAM 3D Body ra 1 bản T-pose
  // mặc định, KHÔNG giữ đúng dáng — nguyên nhân: dáng áp bằng applyEstimatedPose/setLimbAnglePose chỉ là
  // quaternion đặt THẲNG lên bone của model GỐC, không tồn tại ở đâu khác để copy khi state cha sinh ra 1
  // entry PositionedCharacter mới (model .glb mới luôn load ở bind-pose) — khác hẳn "Motion" (animation
  // clip) vốn copy được chỉ bằng cách chép tên clip qua activeMotionByChar. Thêm hàm CHỤP LẠI dáng hiện
  // tại thành bones snapshot (tái dùng NGUYÊN snapshotPoseBones đã có cho "Lưu dáng") để cha gọi NGAY TRƯỚC
  // khi sinh bản sao, rồi áp lại bằng applyPoseDataWhenReady — tái dùng đúng cơ chế save/apply pose có sẵn,
  // không viết lại gì mới.
  getPoseSnapshot: (characterUrl: string) => Record<string, [number, number, number, number]> | null;
  // SỬA (phản hồi thật user: "tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — bản "chờ sẵn sàng"
  // của applyPoseData, dùng ngay sau khi CHA vừa thêm 1 nhân vật MỚI rồi gọi áp dáng lên liền (model .glb
  // tải bất đồng bộ, chưa chắc đã sẵn sàng ngay khung hình kế tiếp) — xem applyPoseDataWhenReady.
  applyPoseDataWhenReady: (characterUrl: string, poseData: Record<string, [number, number, number, number]>) => void;
  // SỬA (phản hồi thật user: "làm thêm khớp ngón tay") — "độ nắm" 1 bàn tay, 0 = xoè đúng bind-pose gốc,
  // 1 = nắm chặt hết cỡ (có thể truyền số lẻ như 0.5 để nắm hờ) — xem setHandGrip.
  setHandGrip: (characterUrl: string, side: "left" | "right", amount: number) => void;
  // THÊM (phản hồi thật user: "vào đâu chỉnh" — thêm thanh trượt chỉnh cổ chân, xem setFootAnglePose) —
  // footBend/footTwist tính bằng RADIAN, truyền ĐỦ CẢ 2 mỗi lần (không cộng dồn), cùng quy ước setHandGrip/
  // setBodyJointPose ở trên — hoạt động độc lập với setLimbAnglePose, không cần biết raise/outward/kneeBend/
  // twist hiện tại (đọc thẳng quaternion ống chân LÚC GỌI, dùng được cả khi chân đang ở tư thế do kéo IK).
  setFootAnglePose: (characterUrl: string, side: "left" | "right", footBend: number, footTwist: number) => void;
  // SỬA (phản hồi thật user: "làm tiếp khớp hông và khớp cổ", chọn kiểu "thanh trượt góc xoay") — mỗi khớp
  // (hip = xương Hips, neck = xương Neck) có 3 góc ĐỘC LẬP: lean (nghiêng trái/phải), bend (cúi/ngửa), twist
  // (xoay) — tính bằng RADIAN, truyền ĐỦ CẢ 3 giá trị mỗi lần gọi (không cộng dồn/nhớ giá trị cũ bên trong,
  // y hệt cách setHandGrip nhận "amount" đầy đủ mỗi lần) vì phía gọi (ThreeDBuilderClient) đã giữ state đủ 3
  // thanh trượt. Xem buildBodyJointRig/setBodyJointPose.
  setBodyJointPose: (
    characterUrl: string,
    joint: "hip" | "neck",
    pose: { lean: number; bend: number; twist: number }
  ) => void;
  // THÊM (tính năng "tạo dáng từ ảnh") — áp 1 EstimatedPose (góc độ ước lượng từ ảnh qua
  // /api/story-video/ai-pose-estimate) lên nhân vật này. WhenReady = bản tự chờ model .glb tải xong,
  // dùng ngay sau khi vừa addCharacter một nhân vật mới (giống applyPoseDataWhenReady).
  applyEstimatedPose: (characterUrl: string, angles: EstimatedPose) => void;
  applyEstimatedPoseWhenReady: (characterUrl: string, angles: EstimatedPose) => void;
  // THÊM (tính năng "click điểm khớp trên ảnh 2D + độ sâu") — xem ghi chú đầy đủ ở getArmBoneLengths.
  getArmBoneLengths: (
    characterUrl: string
  ) => { left: { upper: number; lower: number }; right: { upper: number; lower: number } } | null;
  focusViewCounteringTwist: (spineTwistDeg: number, bodyYawDeg?: number) => void;
  // THÊM (gắn phụ kiện 3D vào xương nhân vật — vd túi xách đeo chéo) — xem ghi chú đầy đủ ở
  // propAttachmentsRef/attachPropToCharacter. boneLabel: "hips"|"chest"|"leftShoulder"|"rightShoulder".
  attachPropToCharacter: (
    propUrl: string,
    characterUrl: string,
    boneLabel: string,
    offsetPosition: [number, number, number],
    offsetRotationDeg: [number, number, number]
  ) => boolean;
  attachPropToCharacterWhenReady: (
    propUrl: string,
    characterUrl: string,
    boneLabel: string,
    offsetPosition: [number, number, number],
    offsetRotationDeg: [number, number, number]
  ) => void;
  detachPropFromCharacter: (propUrl: string) => { worldPosition: [number, number, number]; worldRotationY: number } | null;
  getPropAttachment: (propUrl: string) => { characterUrl: string; boneName: string } | null;
};

function loadImageEl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("load fail"));
    img.src = url;
  });
}

// Ảnh độ sâu Midas (fal-ai/imageutils/depth) — độ sáng CÀNG CAO = CÀNG GẦN máy ảnh (dùng ở
// buildGroundDepthCalibration bên dưới). SỬA (phản hồi thật user: quyết định bỏ hẳn việc dựng lưới địa
// hình gồ ghề từ ảnh độ sâu — kỹ thuật heightmap-từ-độ-sâu liên tục gây lỗi qua nhiều vòng sửa trong
// suốt quá trình làm tính năng này (phẳng + 1 góc vênh, nhiễu "rừng gai nhọn", méo "phễu" cho ảnh phố,
// rồi lại "rừng gai nhọn" cho ảnh thiên nhiên sương mù nhiều cây) — và quan trọng nhất: lưới đó CHỈ
// MANG TÍNH HIỂN THỊ, không ảnh hưởng gì tới độ chính xác đặt vị trí nhân vật (bảng hiệu chuẩn
// buildGroundDepthCalibration bên dưới đọc THẲNG từ depthImageUrl/groundMaskUrl, không đọc gì từ lưới
// 3D) — bỏ hẳn phần dựng địa hình gồ ghề (sampleBrightnessAveraged/smoothGrid/loadGroundWeightGrid/
// buildTerrainGeometry, chỉ được dùng cho việc đó), LUÔN dùng sàn phẳng (buildFlatGroundGeometry bên
// dưới) cho mọi ảnh, không còn phân biệt "tự nhiên/nhân tạo" nữa.

// SỬA (phản hồi thật user: công thức chân trời horizonY cải thiện nhưng vẫn chưa khớp sát mặt đất thật
// — vì nó chỉ là đường cong xấp xỉ chung (1 hằng số DEPTH_SCALE đoán sẵn), không phản ánh đúng hình học
// thật của riêng từng ảnh) — thay bằng hiệu chuẩn THẬT, lấy trực tiếp từ chính ảnh độ sâu + mặt nạ đất
// đã có sẵn (không tốn thêm tiền AI): với mỗi HÀNG pixel của ảnh, lấy độ sáng trung bình các điểm THUỘC
// vùng đất (theo mask) ở đúng hàng đó — ảnh độ sâu Midas "càng sáng càng gần máy ảnh" (xem ghi chú ở
// loadImageEl phía trên) nên độ sáng trung bình mỗi hàng chính là 1 proxy thật cho độ gần/xa của MẶT ĐẤT
// tại đúng hàng ảnh đó, phản ánh đúng góc nghiêng/độ cao camera thật của ảnh này — không còn là đường
// cong đoán chung cho mọi ảnh nữa.
type GroundCalibration = {
  rows: Float32Array; // chỉ số hàng ảnh (0=mép trên) có đủ dữ liệu đất, tăng dần
  nearness: Float32Array; // 0..1 cùng độ dài với rows — 0=xa nhất biết được, 1=gần nhất biết được, TĂNG DẦN theo rows (ép đơn điệu)
  imgHeight: number;
};

function movingAverage1D(arr: number[], radius: number): number[] {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(arr.length - 1, i + radius); j++) {
      sum += arr[j];
      count++;
    }
    out[i] = sum / count;
  }
  return out;
}

// SỬA (phản hồi thật user, gửi ảnh patio bị "vặn như lều" — xác nhận qua đọc code: từ khi bỏ lọc mask
// đất (xem ghi chú ở buildGroundDepthCalibration, quyết định ĐÚNG, không đảo lại), 1 VẬT THỂ SÁNG CỤC BỘ
// nằm giữa khung hình (ở đây là mặt bàn tròn phản chiếu ánh sáng, sáng hơn hẳn nền gạch xung quanh) làm
// độ sáng trung bình đúng dải hàng đó TĂNG VỌT bất thường — và vì bước sau ép "tăng dần nghiêm ngặt" bằng
// running-max, giá trị tăng vọt đó bị KHOÁ CỨNG vĩnh viễn cho MỌI hàng phía sau (running max không bao
// giờ giảm), nén toàn bộ phần sàn thật còn lại vào 1 dải cực hẹp -> đúng hiện tượng "1 bước nhảy Z khổng
// lồ tại 1 chỗ" khiến texture ảnh thật bị kéo giãn/xé toạc tại đúng vị trí đó khi dán lên lưới. Thêm bộ
// lọc TRUNG VỊ (median, không phải trung bình) trước bước làm mượt — trung vị có tính "kháng nhiễu đột
// biến cục bộ" (1 vật sáng hẹp vài chục hàng giữa nền tối rộng sẽ bị trung vị loại bỏ hoàn toàn, khác hẳn
// trung bình/running-max vốn vẫn bị kéo lệch bởi đúng 1 đợt tăng vọt) trong khi VẪN giữ được xu hướng
// sáng dần/tối dần chậm rãi thật của cả mặt sàn theo phối cảnh — không đảo lại quyết định "phủ toàn ảnh,
// không lọc theo mask" đã chốt trước đó (ảnh sương mù/núi xa vẫn có đủ dữ liệu mọi hàng như cũ).
function medianFilter1D(arr: number[], radius: number): number[] {
  const out = new Array(arr.length);
  const windowBuf: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    windowBuf.length = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(arr.length - 1, i + radius); j++) {
      windowBuf.push(arr[j]);
    }
    windowBuf.sort((a, b) => a - b);
    out[i] = windowBuf[Math.floor(windowBuf.length / 2)];
  }
  return out;
}

// Dựng bảng hiệu chuẩn "hàng ảnh <-> độ gần/xa thật" cho 1 ảnh bối cảnh — gọi 1 lần khi ảnh có
// depthImageUrl, cache lại trong state, dùng cho MỌI lượt quy đổi 2D<->3D sau đó (đặt nhân vật từ ảnh
// 2D, đọc lại vị trí khi kéo gizmo trong 3D, và từ giờ CẢ texture phủ sàn — xem buildFlatGroundGeometry).
// SỬA (phản hồi thật user, đo thật bằng script và phát hiện): bản cũ CHỈ lấy dữ liệu depth map ở những
// hàng mà SAM-3 coi là "đất" (groundMaskUrl, alpha > 5%) — trên ảnh nhiều sương mù/núi xa, dải "đất chắc
// chắn" đó có khi chỉ chiếm ~36% chiều cao ảnh, khiến 64% còn lại (trời, núi xa, cây mờ sương) HOÀN TOÀN
// không có dữ liệu, mọi điểm bấm trong vùng đó đều bị kẹp về cùng 1 giá trị "xa nhất", không phân biệt
// được gì (đã đo và vẽ biểu đồ xác nhận). Giờ dùng TOÀN BỘ depth map (mọi hàng, không lọc qua mask) —
// model depth (fal-ai/imageutils/depth) vốn đã ước lượng độ sâu tương đối cho MỌI pixel kể cả trời/cây,
// không chỉ riêng vùng đất — đổi lại độ chính xác tuyệt đối ở vùng đất thật để lấy ĐỘ PHỦ ĐẦY ĐỦ cho
// toàn ảnh, đúng mục đích mới (dùng để đặt camera, cần liên tục/trực quan hơn là chính xác tuyệt đối).
async function buildGroundDepthCalibration(depthUrl: string): Promise<GroundCalibration | null> {
  try {
    const depthImg = await loadImageEl(depthUrl);
    const w = depthImg.naturalWidth || depthImg.width;
    const h = depthImg.naturalHeight || depthImg.height;
    if (!w || !h) return null;

    const dCanvas = document.createElement("canvas");
    dCanvas.width = w;
    dCanvas.height = h;
    const dCtx = dCanvas.getContext("2d");
    if (!dCtx) return null;
    dCtx.drawImage(depthImg, 0, 0);
    const depthData = dCtx.getImageData(0, 0, w, h).data;

    // Không còn lọc theo mask -- lấy độ sáng trung bình CẢ HÀNG, cho MỌI hàng ảnh (rows = 0..h-1 đủ hết).
    const rowBrightness: number[] = new Array(h);
    for (let y = 0; y < h; y++) {
      let sum = 0;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        sum += (depthData[idx] + depthData[idx + 1] + depthData[idx + 2]) / 3;
      }
      rowBrightness[y] = sum / w;
    }

    // Độ sáng CÀNG CAO = CÀNG GẦN (quy ước Midas, xem ghi chú ở loadImageEl) -- nearnessRaw tăng dần theo
    // độ gần, đúng chiều mong muốn luôn, không cần tự dò chiều. Cửa sổ làm mượt rộng hơn bản cũ (9 thay vì
    // 5) để giảm hiện tượng "đoạn phẳng" (plateau) do nhiễu điểm ảnh cục bộ tạo ra khi ép đơn điệu bên
    // dưới (đã đo thấy xảy ra thật trên dải dữ liệu hẹp trước đây, vẫn có thể xảy ra dù hiếm hơn khi phủ
    // toàn bộ ảnh).
    // Bán kính 25 ~ đủ rộng để loại bỏ 1 dải vật thể sáng cục bộ (bàn/ghế/mái che) rộng tới ~50 hàng ảnh
    // liên tiếp (xem ghi chú ở medianFilter1D) trước khi làm mượt bằng trung bình như cũ.
    const despiked = medianFilter1D(rowBrightness, 25);
    const nearnessRaw = movingAverage1D(despiked, 9);

    // Ép ĐƠN ĐIỆU TĂNG DẦN theo thứ tự hàng (ảnh thật luôn có nhiễu cục bộ phá vỡ tính đơn điệu lý
    // thuyết của 1 mặt phẳng đất hoàn hảo) — bắt buộc để nghịch đảo (độ sâu -> hàng) có nghĩa. Dùng
    // running max đơn giản hoá cho pool-adjacent-violators.
    let runningMax = -Infinity;
    const monotone = nearnessRaw.map((v) => {
      runningMax = Math.max(runningMax, v);
      return runningMax;
    });

    // Co giãn percentile 5-95 (cùng cách xử lý outlier như buildTerrainGeometry) rồi chuẩn hoá 0..1.
    const sorted = [...monotone].sort((a, b) => a - b);
    const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
    const lo = pct(0.05);
    const hi = pct(0.95);
    const range = hi - lo || 1;
    const rows = new Float32Array(h);
    const nearness = new Float32Array(h);
    for (let i = 0; i < h; i++) {
      rows[i] = i;
      nearness[i] = Math.min(1, Math.max(0, (monotone[i] - lo) / range));
    }

    return { rows, nearness, imgHeight: h };
  } catch {
    return null; // lỗi tải/đọc ảnh -- nơi dùng tự rơi về công thức horizonY
  }
}

// Từ điểm bấm trên ảnh 2D (y 0..1) suy ra độ sâu 3D (0..maxDepth), dùng bảng hiệu chuẩn thật nếu có —
// nội suy tuyến tính giữa 2 hàng hiệu chuẩn gần nhất; nếu không có hiệu chuẩn (ảnh thiếu mask/chưa đủ
// dữ liệu đất) rơi về công thức phối cảnh xấp xỉ theo horizonY như trước.
function y2DToDepthResolved(y2D: number, calib: GroundCalibration | null, horizonY: number, maxDepth: number): number {
  if (!calib || calib.rows.length < 2) return y2DToDepth(y2D, horizonY, maxDepth);
  const targetRow = y2D * (calib.imgHeight - 1);
  const { rows, nearness } = calib;
  let nearnessAtRow: number;
  if (targetRow <= rows[0]) nearnessAtRow = nearness[0];
  else if (targetRow >= rows[rows.length - 1]) nearnessAtRow = nearness[rows.length - 1];
  else {
    let lo = 0;
    let hi = rows.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (rows[mid] <= targetRow) lo = mid;
      else hi = mid;
    }
    const t = (targetRow - rows[lo]) / (rows[hi] - rows[lo] || 1);
    nearnessAtRow = nearness[lo] + t * (nearness[hi] - nearness[lo]);
  }
  return (1 - nearnessAtRow) * maxDepth; // nearness cao (gần) -> độ sâu thấp
}

// Chiều ngược: từ độ sâu 3D (sau khi kéo gizmo) suy ra lại toạ độ y trên ảnh 2D, dùng bảng hiệu chuẩn
// thật nếu có — tìm kiếm nhị phân trong mảng nearness (đã ép đơn điệu tăng dần theo rows khi dựng bảng).
function depthToY2DResolved(depth: number, calib: GroundCalibration | null, horizonY: number, maxDepth: number): number {
  if (!calib || calib.rows.length < 2) return depthToY2D(depth, horizonY);
  const targetNearness = Math.min(1, Math.max(0, 1 - depth / maxDepth));
  const { rows, nearness } = calib;
  let row: number;
  if (targetNearness <= nearness[0]) row = rows[0];
  else if (targetNearness >= nearness[nearness.length - 1]) row = rows[rows.length - 1];
  else {
    let lo = 0;
    let hi = nearness.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (nearness[mid] <= targetNearness) lo = mid;
      else hi = mid;
    }
    const t = (targetNearness - nearness[lo]) / (nearness[hi] - nearness[lo] || 1);
    row = rows[lo] + t * (rows[hi] - rows[lo]);
  }
  return Math.min(1, Math.max(0, row / (calib.imgHeight - 1)));
}

// Sàn phẳng DUY NHẤT cho mọi ảnh bối cảnh (không còn nhánh địa hình gồ ghề nữa, xem ghi chú ở
// buildGroundDepthCalibration phía trên) — dựng 1 mặt lưới phẳng RÕ RÀNG, cùng kích thước footprint
// (5x5) và phong cách màu nhất quán (xám sáng + khung dây), worldY luôn = 0 (KHÔNG lồi lõm gì, vẫn đúng
// quyết định cũ "luôn giữ sàn phẳng") — cho khung 3D luôn có mặt sàn rõ để nhân vật đứng lên.
// SỬA (phản hồi thật user: "texture và vị trí nhân vật không trùng toạ độ" — đo thật và xác nhận đúng,
// texture bản cũ dùng công thức TUYẾN TÍNH cho Z trong khi vị trí nhân vật dùng bảng hiệu chuẩn PHI
// TUYẾN TÍNH thật, 2 công thức khác nhau trên cùng 1 trục) — giờ truyền calib/horizonY vào đây, dùng
// ĐÚNG 1 hàm y2DToDepthResolved duy nhất (giống hệt hàm tính vị trí nhân vật) để suy Z cho từng HÀNG lưới
// — khoảng cách giữa các hàng không còn đều nhau nữa (co giãn theo đúng bảng thật), nhưng sàn vẫn phẳng
// tuyệt đối (Y=0), không phải lưới địa hình gồ ghề. UV giữ nguyên tuyến tính theo v gốc (không đổi) vì đó
// chỉ là toạ độ LẤY MẪU trên ảnh texture (không gian pixel ảnh, độc lập với vị trí thế giới 3D).
// SỬA (phản hồi thật user, chốt lại: "xóa sam đi mà hiệu ứng trên thảm 3D vẫn còn" — tắt texture rồi mà
// dải sương mù vẫn hiện trên chính sàn xám, vì mist trộn thẳng vào màu đỉnh lưới của CẢ sàn gốc, không
// riêng gì lớp texture đã tắt) — bỏ hẳn hiệu ứng màu sương, sàn luôn 1 màu xám đồng nhất, không gradient.
// SỬA (phản hồi thật user, gửi ảnh mẫu viewport Blender: "hình nền lưới 3D bị lóa, cho màu giống thế
// này" — 0x475569 (slate-600) là xám-XANH khá sáng, tương phản mạnh với nền renderer rất tối
// (0x0b1220, xem setClearColor) tạo cảm giác sàn "lóa"/chói. Đổi sang xám TRUNG TÍNH tối hơn hẳn
// (0x3a3a3a), khớp đúng tông màu sàn lưới mặc định của Blender trong ảnh mẫu.
function buildFlatGroundGeometry(
  gridW = 24,
  gridH = 20,
  calib: GroundCalibration | null = null,
  horizonY = 0.5,
  maxDepth = 5,
  nearColor = new THREE.Color(0x3a3a3a)
): THREE.BufferGeometry {
  const positions = new Float32Array(gridW * gridH * 3);
  const colors = new Float32Array(gridW * gridH * 3);
  const uvs = new Float32Array(gridW * gridH * 2);
  // SỬA (phản hồi thật user, gửi ảnh chụp "vẫn bị lóa" sau khi đã bật logarithmicDepthBuffer — xác nhận
  // KHÔNG PHẢI do thiếu độ chính xác depth buffer, mà do chính HÌNH HỌC bị TRÙNG LẶP thật sự: khi chưa
  // có ảnh bối cảnh (calib=null), y2DToDepth() CLAMP PHẲNG mọi hàng có v<=horizonY về CÙNG 1 giá trị
  // maxDepth — với horizonY mặc định 0.5, gần nửa số hàng lưới (iy=0..gridH/2) rơi vào vùng này, tất cả
  // XẾP CHỒNG Y HỆT NHAU tại Z=-maxDepth (0 khoảng cách thật giữa chúng) — không phải lỗi độ chính xác,
  // mà là hàng chục tam giác THỰC SỰ cùng toạ độ, không depth buffer nào (kể cả logarithmic) phân biệt
  // nổi, tranh nhau hiển thị ngẫu nhiên -> đúng hình "giấy rách" đã thấy. Fix tại gốc: ép Z LUÔN tăng dần
  // nghiêm ngặt theo từng hàng (prevZ - epsilon khi công thức cho ra giá trị trùng/lùi) — chỉ lệch 1 phần
  // nghìn đơn vị, mắt không nhận ra, nhưng không còn 2 hàng nào trùng Z tuyệt đối nữa.
  // Z đi từ -maxDepth (xa, iy=0) tăng dần về 0 (gần, iy=gridH-1) — vùng bị CLAMP PHẲNG (trùng Z) luôn
  // nằm ở ĐẦU dãy (iy nhỏ, v<=horizonY), nên ép tăng dần NGHIÊM NGẶT theo chiều iy tăng (không phải giảm).
  let prevRowZ = -Infinity;
  const rowZ = new Float32Array(gridH);
  for (let iy = 0; iy < gridH; iy++) {
    const v = iy / (gridH - 1);
    let z = -y2DToDepthResolved(v, calib, horizonY, maxDepth);
    if (z <= prevRowZ) z = prevRowZ + 0.001;
    rowZ[iy] = z;
    prevRowZ = z;
  }
  for (let iy = 0; iy < gridH; iy++) {
    for (let ix = 0; ix < gridW; ix++) {
      const u = ix / (gridW - 1);
      const v = iy / (gridH - 1);
      const vi = (iy * gridW + ix) * 3;
      const z = rowZ[iy];
      positions[vi] = (u - 0.5) * 5;
      positions[vi + 1] = 0;
      positions[vi + 2] = z;
      colors[vi] = nearColor.r;
      colors[vi + 1] = nearColor.g;
      colors[vi + 2] = nearColor.b;
      const ui = (iy * gridW + ix) * 2;
      uvs[ui] = u;
      // Three.js mẫu texture với v=0 ở MÉP DƯỚI ảnh (quy ước flipY mặc định), còn v hình học ở đây ứng
      // với MÉP TRÊN ảnh gốc (v=0 -> xa/horizon, xem Z bên trên) -- phải lật lại mới khớp đúng ảnh gốc.
      uvs[ui + 1] = 1 - v;
    }
  }
  const indices: number[] = [];
  for (let iy = 0; iy < gridH - 1; iy++) {
    for (let ix = 0; ix < gridW - 1; ix++) {
      const a = iy * gridW + ix;
      const b = a + 1;
      const c = a + gridW;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// SỬA (phản hồi thật user: "kẻ lưới ô vuông bỏ lưới chéo đi" rồi "để cho nhân vật hiển thị đúng tâm thì
// em phải cho 2 lưới ngang dọc tại tâm, và từ đó mới phát triển lưới ra") — bản trước chia đều lưới theo
// CHỈ SỐ hàng/cột trong hệ toạ độ ảnh (u/v) rồi mới quy đổi sang thế giới 3D qua y2DToDepthResolved —
// công thức này PHI TUYẾN theo chiều sâu (dồn cụm gần mép xa khi chưa có ảnh bối cảnh thật để hiệu
// chuẩn), nên tâm hình học của lưới (v=0.5) KHÔNG trùng với tâm thật của thảm theo world Z (nơi nhân vật
// mặc định đứng — xem addCharacter() ở ThreeDBuilderClient.tsx, world Z=-2.5 ứng với y2D=0.75, không phải
// v=0.5). Đổi hẳn sang dựng lưới TRỰC TIẾP trong toạ độ thế giới (world space), đều tăm tắp theo đơn vị
// thật, XUẤT PHÁT từ đúng tâm thảm (centerX, centerZ) rồi lan đều ra 2 bên — đảm bảo LUÔN có đúng 1 đường
// ngang và 1 đường dọc đi qua chính giữa, bất kể chia bao nhiêu ô. Không còn phụ thuộc groundCalib/
// horizonY nữa (đây chỉ là lưới tham chiếu trực quan, không phải geometry sàn thật — sàn thật vẫn dùng
// buildFlatGroundGeometry với công thức hiệu chuẩn riêng, không đổi gì).
function buildGridLines(halfWidth: number, centerZ: number, depth: number, step: number, lineColor = 0xa1a1aa): THREE.LineSegments {
  const positions: number[] = [];
  const minX = -halfWidth;
  const maxX = halfWidth;
  const minZ = -depth;
  const maxZ = 0;

  // Đường dọc (X cố định, chạy dọc theo Z) — bắt đầu từ centerX=0, lan ra 2 bên theo step cho tới khi
  // chạm biên thảm.
  for (let x = 0; x <= maxX + 1e-6; x += step) {
    positions.push(x, 0, minZ, x, 0, maxZ);
    if (x > 1e-6) positions.push(-x, 0, minZ, -x, 0, maxZ);
  }
  // Đường ngang (Z cố định, chạy ngang theo X) — bắt đầu từ centerZ (đúng tâm thật, nơi nhân vật mặc định
  // đứng), lan ra 2 bên theo step cho tới khi chạm biên thảm (kẹp trong [minZ, maxZ] vì centerZ có thể
  // không nằm giữa tuyệt đối khoảng đó).
  for (let z = centerZ; z <= maxZ + 1e-6; z += step) {
    positions.push(minX, 0, z, maxX, 0, z);
  }
  for (let z = centerZ - step; z >= minZ - 1e-6; z -= step) {
    positions.push(minX, 0, z, maxX, 0, z);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
  // SỬA (phản hồi thật user: "có ánh sáng gì bị lóa" — xác nhận qua test thật KHÔNG PHẢI lỗi ánh sáng
  // (sàn dùng MeshBasicMaterial, không tính ánh sáng/đổ bóng gì cả) — nguyên nhân THẬT là các đường lưới
  // MỎNG + TRONG SUỐT (transparent, opacity 0.55) chồng chéo nhau trong không gian màn hình khi camera
  // nhìn gần như song song mặt sàn (góc grazing) — nhiều đường cùng hội tụ về 1 vùng pixel nhỏ, trộn alpha
  // không đều tạo vệt sáng/tối loang lổ như "ánh sáng bị lóa". Bỏ hẳn transparent/opacity (vẽ ĐẶC, không
  // trộn alpha) — khử hẳn kiểu lỗi chồng-trong-suốt này.
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: lineColor }));
}

// SỬA (phản hồi thật user: muốn 1 viền tím bao 3 cạnh trái/dưới/phải quanh ảnh 2D VÀ quanh mép khối
// 3D, để khách dễ đối chiếu hướng nhìn giữa 2 bên — đúng kiểu user tự vẽ tay bằng bút đỏ để kiểm chứng)
// — lấy ĐÚNG toạ độ các đỉnh biên của lưới đã dựng (bám theo độ cao thật tại từng điểm, không vẽ phẳng
// cứng) để viền không bị lơ lửng/chìm vào địa hình khi địa hình có độ cao thật. Thứ tự điểm: TRÁI (từ xa
// về gần) -> DƯỚI/GẦN (trái sang phải) -> PHẢI (gần ra xa) — đúng 1 nét liền, không vẽ cạnh TRÊN (ứng
// với mép xa/đỉnh ảnh 2D, cũng không viền trong bản gốc user vẽ tay).
function buildEdgeOutline(positions: Float32Array, gridW: number, gridH: number): THREE.Line {
  const pts: THREE.Vector3[] = [];
  for (let iy = 0; iy < gridH; iy++) {
    const vi = (iy * gridW + 0) * 3;
    pts.push(new THREE.Vector3(positions[vi], positions[vi + 1], positions[vi + 2]));
  }
  for (let ix = 0; ix < gridW; ix++) {
    const vi = ((gridH - 1) * gridW + ix) * 3;
    pts.push(new THREE.Vector3(positions[vi], positions[vi + 1], positions[vi + 2]));
  }
  for (let iy = gridH - 1; iy >= 0; iy--) {
    const vi = (iy * gridW + (gridW - 1)) * 3;
    pts.push(new THREE.Vector3(positions[vi], positions[vi + 1], positions[vi + 2]));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x8b5cf6, linewidth: 2 }));
  return line;
}

// SỬA (phản hồi thật user, gửi ảnh mẫu "khối cầu 3 vòng tròn": "hôm qua mình đã thiết kế các mũi tên để
// xoay nhân vật nhưng vẫn thấy chưa ổn nên mình sẽ thiết kế lại...bây giờ anh sẽ đưa cho em hình này để
// xoay nhân vật. Khi bấm vào nhân vật thì hình này hiện ra bên cạnh. Hình màu đỏ sẽ dùng để xoay nhân
// vật nằm ngửa, hình màu xanh lá sẽ xoay nhân vật nằm nghiêng (2 kiểu xoay này dùng tâm là gốc của
// vector di chuyển), hình màu xanh dương sẽ xoay nhân vật theo trục Y" — bỏ hẳn 2 kiểu thiết kế cũ
// (2 nửa cung + mũi tên kiểu Y, và 2 đường cong mảnh kiểu X/Z), thay bằng 3 VÒNG TRÒN ĐẦY ĐỦ lồng vào
// nhau tạo hình khối cầu, giống hệt ảnh mẫu — mỗi vòng là 1 "đường tròn lớn" (great circle) của hình
// cầu, nằm trong mặt phẳng VUÔNG GÓC với trục xoay mà nó đại diện. Dựng 1 hàm DÙNG CHUNG cho cả 3 trục:
// vẽ 1 vòng tròn đầy đủ (360°) nằm trong mặt phẳng XZ cục bộ (giả định trục xoay là Y cục bộ), rồi bọc
// trong 1 group NGOÀI xoay bằng quaternion để trục Y cục bộ đó trùng với trục xoay THẬT mong muốn (axis)
// — same kỹ thuật tái dùng hình học đã chứng minh hiệu quả ở các bản thiết kế trước, không cần tính lại
// công thức riêng cho từng trục.
// SỬA (phản hồi thật user: "bất kể lưới 3D đang ở vị trí nào khối hình cầu cũng phải theo chiều Z" + xác
// nhận "luôn quay mặt về camera (billboard)") — bỏ hẳn quaternion CỐ ĐỊNH gán 1 lần lúc tạo (world-aligned
// theo trục axis truyền vào) — giờ hướng của cả 3 vòng được tính lại MỖI KHUNG HÌNH dựa theo trục camera
// (xem updateGizmoBillboard, gọi trong loop() render), không phụ thuộc trục world X/Y/Z hay vị trí nhân
// vật/lưới 3D nữa — tham số `axis` ở đây chỉ còn dùng để set hướng ban đầu (tránh lóe hình 1 khung lúc mới
// tạo), updateGizmoBillboard sẽ ghi đè ngay khung hình kế tiếp.
// SỬA (phản hồi thật user: "cho các đường của hình cầu đậm nét thêm" — THREE.Line mảnh dùng LineBasicMaterial
// không thể chỉnh độ dày thật trên web (thuộc tính linewidth bị hầu hết trình duyệt/driver WebGL bỏ qua,
// luôn vẽ 1px bất kể set gì) — đổi hẳn sang ống (TubeGeometry) quét quanh đúng đường tròn cũ, có bề dày
// THẬT điều chỉnh được qua tubeRadius, nhìn đậm nét rõ ràng ở mọi trình duyệt/độ phân giải màn hình.
// SỬA (phản hồi thật user, gửi ảnh mẫu 1 vòng tròn chia 3 đoạn màu quanh nhân vật: "bây giờ không làm
// xoay theo hình cầu nữa mà em tạo 3 đoạn để tạo thành vòng tròn quanh nhân vật gồm 3 màu") — bỏ hẳn kiểu
// cũ "3 vòng tròn ĐẦY ĐỦ 360°, mỗi vòng nằm trên 1 mặt phẳng trục khác nhau tạo hình quả cầu" (khó bắt
// chuột vì có vòng nhìn gần như nghiêng hẳn cạnh tuỳ góc camera). Đổi sang "1 vòng tròn DUY NHẤT, chia 3
// CUNG 120° màu khác nhau, cả 3 cung CÙNG nằm trên 1 mặt phẳng LUÔN quay mặt thẳng về camera (billboard)"
// — luôn hiện tròn đều 100%, không bao giờ bị nhìn nghiêng cạnh dù ở góc camera gizmo nào, giải quyết dứt
// điểm việc khó bắt chuột do hình dạng elip méo. buildArcRing thay cho buildCircleRing cũ: chỉ vẽ 1 cung
// từ startAngle đến endAngle (radian) thay vì quét đủ 360°; quaternion căn hướng (facing) do nơi gọi
// truyền vào — DÙNG CHUNG CHO CẢ 3 CUNG để chúng luôn đồng phẳng, ghép lại thành 1 vòng tròn hoàn chỉnh.
// SỬA (lỗi thật phát hiện qua video màn hình user quay: "di chuột gần TÂM vòng tròn mới bắt trúng đường
// đỏ" — nguyên nhân KHÔNG phải thuật toán bắt chuột, mà là 2 chỗ định nghĩa kích thước khung gizmo LỆCH
// NHAU: effect dựng renderer dùng SIZE=220 (đã tăng từ 160 theo yêu cầu trước "to hơn hẳn"), nhưng div
// bọc ngoài (gizmoRingWrapRef, nơi pickGizmoRingAt đọc getBoundingClientRect() để tính toạ độ) vẫn còn
// hardcode width/height=160 — SÓT lại khi đổi SIZE, không có ai cập nhật theo. Canvas thật vẽ to 220px
// (tràn ra ngoài khung 160px khai báo), nhưng vùng bắt chuột lại tính theo khung 160px nhỏ hơn — khiến
// toàn bộ "vùng bắt" bị co lại còn ~73% và lệch về phía góc trên-trái so với hình vẽ thật mắt nhìn thấy,
// đúng y hệt triệu chứng "gần tâm mới bắt trúng cung ở rìa". Gộp về 1 hằng số DUY NHẤT dùng chung cho cả
// renderer lẫn CSS div để không thể lệch nhau lần nữa.
// SỬA (phản hồi thật user: "khi không có camera thì lấy màn hình chính để render" — dialog "Render
// preview" cho phép xuất ảnh/video từ chính góc nhìn orbit đang xem trong khung 3D chính, không bắt buộc
// phải đặt 1 vật thể camera nào — xem renderCameraSnapshot/beginVideoCapture/renderVideoCaptureFrame nhận
// giá trị sentinel NÀY làm cameraId thay vì 1 id camera thật) — export để ThreeDBuilderClient.tsx dùng
// ĐÚNG 1 hằng số, không gõ tay chuỗi lặp lại ở 2 nơi dễ lệch nhau.
export const EXPORT_CURRENT_VIEW_ID = "__current_view__";
export const GIZMO_RING_SIZE = 220;
// Tỉ lệ độ dày nét vẽ của vòng xoay so với bán kính — dùng CHUNG cho buildArcRing (lúc tạo) lẫn
// setRingArcRange (lúc phồng/thu khi hover), tránh lệch nhau như bug GIZMO_RING_SIZE từng gặp ở trên.
const RING_TUBE_RADIUS_RATIO = 0.01;

function buildArcRing(radius: number, color: number, startAngle: number, endAngle: number, facing: THREE.Quaternion): THREE.Group {
  const SEGMENTS = 32;
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= SEGMENTS; i++) {
    const t = startAngle + ((endAngle - startAngle) * i) / SEGMENTS;
    points.push(new THREE.Vector3(Math.cos(t) * radius, 0, Math.sin(t) * radius));
  }
  const curve = new THREE.CatmullRomCurve3(points, false); // cung hở, KHÔNG khép kín như vòng tròn đầy đủ
  // SỬA LẦN 3 (phản hồi thật user: "em cho nét nhỏ lại đi" — 0.3×radius quá to, user muốn nhỏ lại) — giảm
  // về 0.06×radius (≈6.6px đường kính — mỏng hơn hẳn bản 0.3, vẫn dày hơn bản gốc 0.035 một chút).
  // SỬA LẦN 4 (phản hồi thật user: "nét đậm quá" — giảm tiếp 0.06 -> 0.035×radius, mỏng hẳn lại.
  // SỬA LẦN 5 (phản hồi thật user: "mỏng thêm 1 nửa nữa" — giảm tiếp 0.035 -> 0.0175×radius).
  // SỬA LẦN 6 (phản hồi thật user, sau khi đổi sang 3 nửa vòng thật theo trục: "đường nét hơi đậm" — giảm
  // tiếp 0.0175 -> 0.01×radius).
  const tubeRadius = radius * RING_TUBE_RADIUS_RATIO;
  const geo = new THREE.TubeGeometry(curve, SEGMENTS, tubeRadius, 8, false);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color }));
  const outer = new THREE.Group();
  outer.add(mesh);
  outer.quaternion.copy(facing);
  outer.visible = false;
  // SỬA (phản hồi thật user, test trên điện thoại thật: "lưới hình cầu rất khó bám chuột, băt chuôt khó
  // và không chính xác" — bản trước thêm 1 ống vô hình to hơn để raycast dễ trúng hơn, NHƯNG 3 ống vô
  // hình to của 3 trục chồng lấn nhau ngay gần tâm, raycast trả về trục đầu tiên trúng theo THỨ TỰ mảng
  // (x→y→z) chứ không phải trục GẦN NHẤT — bấm gần ranh giới 2 vòng dễ trúng nhầm trục kia ("không chính
  // xác"). Đổi hẳn cách bắt: lưu bán kính thật (radius) vào userData để pickGizmoRingAt tự tính khoảng
  // cách từ tia chuột tới ĐƯỜNG TRÒN của cả 3 trục rồi chọn trục GẦN NHẤT trong 1 ngưỡng rộng rãi — vừa dễ
  // bắt (ngưỡng rộng) vừa luôn đúng trục gần chuột nhất (không còn phụ thuộc thứ tự mảng).
  outer.userData.radius = radius;
  outer.userData.startAngle = startAngle;
  outer.userData.endAngle = endAngle;
  return outer;
}

// SỬA (phản hồi thật user, gửi ảnh mẫu Blender: "trỏ vào nửa đường tròn nào thì nửa đó tạo thành 1
// đường tròn đầy và sáng hơn, các nửa khác ẩn đi") — regenerate lại TubeGeometry của 1 ring đã có sẵn
// theo range góc mới (gọi khi hover vào/ra khỏi 1 trục ở updateRingHover), KHÔNG tạo lại ring/material
// mới — chỉ thay geometry + cập nhật lại userData.startAngle/endAngle để distanceScreenToRingCurve (bắt
// chuột) tự động dò đúng theo hình dạng mới (hàm đó đọc lại userData mỗi lần gọi, không cache).
function setRingArcRange(ring: THREE.Group, startAngle: number, endAngle: number) {
  const mesh = ring.children[0] as THREE.Mesh | undefined;
  if (!mesh) return;
  const radius = ring.userData.radius as number;
  const SEGMENTS = 32;
  const tubeRadius = radius * RING_TUBE_RADIUS_RATIO;
  const closed = Math.abs(endAngle - startAngle) >= Math.PI * 2 - 1e-6;
  const points: THREE.Vector3[] = [];
  const count = closed ? SEGMENTS : SEGMENTS + 1;
  for (let i = 0; i < count; i++) {
    const t = startAngle + ((endAngle - startAngle) * i) / SEGMENTS;
    points.push(new THREE.Vector3(Math.cos(t) * radius, 0, Math.sin(t) * radius));
  }
  const curve = new THREE.CatmullRomCurve3(points, closed);
  const geo = new THREE.TubeGeometry(curve, SEGMENTS, tubeRadius, 8, closed);
  mesh.geometry.dispose();
  mesh.geometry = geo;
  ring.userData.startAngle = startAngle;
  ring.userData.endAngle = endAngle;
}

// Xem trước 3D NHIỀU nhân vật cùng lúc, đặt đúng vị trí tương đối đã chọn trên ảnh bối cảnh 2D — mở
// rộng từ components/MannequinPreviewCard.tsx (vốn chỉ có 1 mannequin xoay tại chỗ). Khác biệt chính:
// (1) nhiều mannequin, mỗi cái nhân bản từ CÙNG 1 hình buildMannequin() (xem mục 18.3 kế hoạch đã lưu
// memory — không cần tạo model mới cho từng người), đặt vào world-position tính từ x/y; (2) địa hình
// (dựng từ Fal depth, xem buildTerrainGeometry) LUÔN ĐỨNG YÊN — camera cố định, không orbit cả cảnh
// nữa (bản trước làm vậy, user phản hồi không đúng ý: "đừng cho mô hình phong cảnh quay") — khách chỉ
// bấm-kéo TRÚNG 1 mannequin mới xoay riêng người đó tại chỗ (raycasting, xem pickMannequinAt), giống
// đúng cách mannequin đơn cũ hoạt động, áp dụng cho từng người khi có nhiều người.
export const LocationPositionStage3D = forwardRef<LocationPositionStage3DHandle, Props>(function LocationPositionStage3D(
  {
    characters,
    depthImageUrl,
    groundMaskUrl,
    testPoints = [],
    onCharacterMove,
    onCharacterRotate,
    onCharacterRotateX,
    onCharacterRotateZ,
    onCharacterElevate,
    onCharacterWorldXZ,
    onCharacterScale,
    onCharacterPathFacing,
    onCharacterPreFacingRotation,
    onCharacterPathLocked,
    onCharacterSelect,
    onCharacterDeleteRequest,
    onCharacterTransform,
    horizonY = 0.5,
    onCanvasReady,
    lightSettings,
    characterHeightUnits = 1.6,
    cameraPreviewMountEl,
    onCamerasChanged,
    onCamerasListChanged,
    onCameraSelect,
    onCameraTransform,
    onCameraViewActiveChanged,
    motionPanelLabel,
    motionPanelParams,
    motionPanelMirrorAvailable,
    onMotionPanelChange,
    onMotionPanelStop,
    onPathSelect,
    onPathTargetChange,
    onPathTransformChange,
    onPathListChange,
    onCustomPoseListChange,
    onPoseEditChange,
  }: Props,
  ref
) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  // SỬA (phản hồi thật user: "làm thêm nút gộp nhân vật... muốn gộp 2 nhân vật lại với nhau" — logic lan
  // truyền di chuyển/xoay cho nhóm (objectChange/beginRingDrag/applyRingDrag) nằm trong effect dựng
  // renderer/gizmo CHỈ CHẠY 1 LẦN LÚC MOUNT (deps []) — đọc thẳng biến `characters` (prop) bên trong các
  // callback đó sẽ bị "đóng băng" mãi mãi ở giá trị NGAY LÚC MOUNT (thường là mảng rỗng), không bao giờ
  // thấy characters mới/groupId mới gán sau này — y hệt lớp bug closure cũ đã gặp với horizonY/groundCalib
  // (xem horizonYRef/groundCalibRef). Dùng 1 ref luôn đồng bộ giá trị MỚI NHẤT, đọc charactersRef.current
  // thay vì characters trực tiếp ở mọi chỗ bên trong effect 1-lần đó.
  const charactersRef = useRef(characters);
  useEffect(() => {
    charactersRef.current = characters;
  }, [characters]);
  // SỬA (phản hồi thật user: "xây dựng tính năng Motions") — 1 AnimationMixer riêng cho MỖI nhân vật đang
  // có animation (key = characterUrl, xem effect dựng mannequin) — clipName=null nghĩa là KHÔNG phát gì
  // (đứng yên nguyên dáng bind pose/T-pose như hành vi cũ trước khi có Motions), giữ nguyên cho tới khi
  // setCharacterMotion() được gọi. mixer.update() chạy mỗi khung hình trong loop() chính (xem bên dưới).
  const motionMixersRef = useRef<
    Map<
      string,
      {
        mixer: THREE.AnimationMixer;
        clips: THREE.AnimationClip[];
        // SỬA (phản hồi thật user: panel "Flair" — Mirror thật) — bộ clip ĐÃ LẬT TRÁI-PHẢI sẵn (tải thêm
        // từ Mixamo với tuỳ chọn Mirror bật, xem loadManModel/mirrorAnimations) — undefined nếu model này
        // chưa có bản mirror nào (cũ, trước khi tính năng Mirror được thêm) — setCharacterMotion tự fallback
        // về clips thường nếu thiếu.
        mirrorClips?: THREE.AnimationClip[];
        action: THREE.AnimationAction | null;
        clipName: string | null;
        // SỬA (phản hồi thật user: thêm Trim/Tốc độ/Mirror) — chuỗi khoá gộp mọi tham số đang áp dụng
        // (clipName|speed|trimStart|trimEnd|mirror), dùng để biết lần gọi setCharacterMotion() MỚI có THẬT
        // SỰ khác lần trước không — tránh phát lại/fade lại không cần thiết khi slider gọi lại với giá trị
        // y hệt (vd re-render không đổi gì).
        paramsKey: string | null;
        // SỬA (phản hồi thật user: "nhân vật 1 đang chuyển động mà chọn thêm nhân vật 2 thì nhân vật 1 bị
        // ngắt luôn" — xem effect "Dựng lại mannequin", nhánh khôi phục động tác sau khi rebuild) — lưu
        // lại ĐÚNG 4 tham số (speed/trimStart/trimEnd/mirror) đang áp dụng, không chỉ gộp chung vào
        // paramsKey (dạng chuỗi khó tách lại) — dùng để GỌI LẠI setCharacterMotion với ĐÚNG tham số cũ
        // ngay sau khi effect kia tạo mixer MỚI (do thêm/xoá 1 nhân vật KHÁC khiến toàn bộ mannequin bị
        // dựng lại), khôi phục y hệt động tác đang phát thay vì rơi về bind pose đứng yên.
        speed: number;
        trimStart: number;
        trimEnd: number;
        mirror: boolean;
      }
    >
  >(new Map());
  const motionClockRef = useRef(new THREE.Clock());
  // SỬA (phản hồi thật user: "kéo tay nhân vật tới 1 toạ độ... lưu lại bằng code, đặt tên, gọi lại bằng
  // tên" — tính năng pose tay bằng IK) — mỗi nhân vật có 2 "cánh tay IK" (trái/phải), mỗi cánh tay gồm 1
  // CCDIKSolver RIÊNG (không dùng chung giữa 2 nhân vật, giống mixer — mỗi SkinnedMesh/skeleton là bản
  // sao riêng từ cloneSkeleton) + 1 khớp "đích" giả (targetDummy, thật ra là 1 THREE.Bone KHÔNG tham gia
  // skinning, chỉ dùng làm điểm neo cho CCDIKSolver đọc matrixWorld — xem buildArmIK) + 1 quả cầu nhỏ
  // nhìn thấy được (handleMesh) để bấm/kéo. mesh lưu lại để save/apply pose đọc thẳng skeleton.bones.
  // SỬA (phản hồi thật user: "tiếp tục làm khớp chân") — thêm legLeft/legRight CẠNH left/right (tay) chứ
  // không đổi tên left/right thành armLeft/armRight — left/right (tay) đã có hàng chục chỗ đọc trong file,
  // đổi tên sẽ phải sửa khắp nơi không cần thiết. Chỉ đăng ký 1 nhân vật vào map này khi CẢ 4 chuỗi (2 tay +
  // 2 chân) đều dựng được (xem rebuild effect) — đơn giản hoá: model nào thiếu dù chỉ 1 trong 4 (hiếm, chỉ
  // xảy ra với rig lạ không theo quy ước man.glb/Mixamo) thì bỏ qua HẲN tính năng pose-edit cho người đó,
  // không cần xử lý "có tay không chân"/"có chân không tay" nửa vời.
  const characterIKRef = useRef<
    Map<
      string,
      {
        mesh: THREE.SkinnedMesh;
        left: ArmIKEntry;
        right: ArmIKEntry;
        legLeft: ArmIKEntry;
        legRight: ArmIKEntry;
        // SỬA (phản hồi thật user: "làm thêm khớp ngón tay") — danh sách đốt ngón tay mỗi bên, xem
        // FingerSegment/buildFingerRig/setHandGrip. Có thể rỗng (không dùng [] as const để tránh nhầm
        // readonly) nếu model không khớp quy ước tên khớp ngón tay nào đã biết — KHÔNG chặn đăng ký cả
        // nhân vật như tay/chân (ngón tay là tính năng PHỤ, model thiếu ngón tay vẫn dùng IK tay/chân
        // bình thường).
        fingerLeft: FingerSegment[];
        fingerRight: FingerSegment[];
        // SỬA (phản hồi thật user: "các ngón tay đang co gập về phía ngón cái") — trục "bản lề" DUY NHẤT
        // dùng chung cho cả 4 ngón (trừ cái) mỗi bên, biểu diễn trong không gian CỤC BỘ của xương bàn tay
        // (Hand) — xem buildFingerRig/setHandGrip. null nếu model thiếu ngón trỏ/út để đo (fallback về cách
        // cũ trong setHandGrip).
        fingerFlexionAxisLeft: THREE.Vector3 | null;
        fingerFlexionAxisRight: THREE.Vector3 | null;
        // SỬA (phản hồi thật user: "ngón cái phải quay ngược lại"/"ngược chiều với các ngón kia") — trục
        // bản lề RIÊNG của ngón cái (khác hẳn trục 4 ngón kia, xem buildFingerRig) — null nếu model thiếu
        // ngón cái/ngón trỏ để đo.
        thumbAxisLeft: THREE.Vector3 | null;
        thumbAxisRight: THREE.Vector3 | null;
        // SỬA (phản hồi thật user: "hơi hướng về phía ngón cái, cho hướng về phía ngón út 1 ít") — trục
        // PHỤ dùng chỉnh lệch ngang nhẹ khi nắm, xem buildFingerRig/setHandGrip.
        lateralAxisLeft: THREE.Vector3 | null;
        lateralAxisRight: THREE.Vector3 | null;
        // SỬA (phản hồi thật user: "làm tiếp khớp hông và khớp cổ") — xem BodyJointRig/buildBodyJointRig.
        // null nếu model thiếu xương Hips/Neck (hoặc thiếu Spine/Spine1/Spine2 để tính chuỗi tới Neck).
        hipJoint: BodyJointRig | null;
        neckJoint: BodyJointRig | null;
      }
    >
  >(new Map());
  // THÊM (phản hồi thật user: "có cách nào gắn cho nhân vật đeo túi được không" + "phải xoay theo nhân
  // vật" — xác nhận cần vật thể 3D thật gắn vào xương, không phải ảnh AI chỉnh tĩnh) — theo dõi đồ vật
  // (Props, rawScale=true) nào đang được GẮN vào xương của nhân vật nào (vd túi xách gắn vào Hông/Vai),
  // kèm độ lệch vị trí/góc XOAY CỤC BỘ do user tự chỉnh (xem floating panel "Gắn phụ kiện"). Effect "Dựng
  // lại mannequin" (xem reapplyPropAttachments bên dưới, gọi NGAY SAU khi dựng xong MỌI nhân vật/đồ vật)
  // phải ĐỌC LẠI map này mỗi lần dựng lại — object Group của đồ vật bị HUỶ + TẠO MỚI mỗi lần effect đó
  // chạy (giống mọi nhân vật khác), nên việc gắn-vào-xương (bone.add) phải làm LẠI từ đầu mỗi lần, không
  // tồn tại được qua 1 lần dựng lại nếu không có cơ chế này — cùng nguyên lý với oldArmPoseSnapshots/
  // oldHipsSnapshots (chụp trạng thái cần giữ TRƯỚC khi xoá, áp lại SAU khi dựng xong).
  const propAttachmentsRef = useRef<
    Map<
      string, // url của ĐỒ VẬT (prop) đang gắn
      {
        characterUrl: string; // url của NHÂN VẬT đang đeo đồ vật này
        boneName: string; // tên xương THẬT đã tìm thấy lúc gắn (không phải tên hiển thị như "Hông")
        offsetPosition: [number, number, number];
        offsetRotationDeg: [number, number, number];
        // SỬA (bug thật đo được 2026-12-24: túi gắn đúng khớp nhưng KHÔNG HIỆN HÌNH) — xương (Bone) của
        // rig Mixamo mang theo scale rất nhỏ kế thừa từ bind pose (đo thật: ~0.0055, không phải 1 như giả
        // định ban đầu). bone.add(propGroup) chỉ đổi parent, KHÔNG tự bù lại scale — propGroup.scale giữ
        // nguyên giá trị cũ (vd 0.04, đúng khi còn là con trực tiếp của scene) nên scale THẾ GIỚI thực tế
        // sau khi gắn = 0.04 × 0.0055 ≈ 0.00022 — nhỏ tới mức vô hình. Lưu lại scale THẾ GIỚI mong muốn
        // (đo tại thời điểm user bấm "Gắn", TRƯỚC khi reparent) để mỗi lần reapplyPropAttachments chạy lại
        // (kể cả sau khi dựng lại mannequin, xương mới được tạo lại) đều bù CHÍNH XÁC theo scale thật của
        // xương lúc đó — không hard-code 1 hằng số cố định.
        desiredWorldScale: [number, number, number];
      }
    >
  >(new Map());
  // Hình học/vật liệu quả cầu tay cầm IK — DÙNG CHUNG cho mọi nhân vật/cả 2 tay (cùng kiểu dữ liệu object
  // 3D có thể gắn nhiều Mesh khác nhau trỏ chung 1 geometry/material, không tốn thêm bộ nhớ GPU mỗi lần
  // dựng lại mannequin — khác hẳn kiểu "tạo mới + dispose" của rebuildPathVisual, vì ở đó hình dạng đổi
  // liên tục theo số điểm còn ở đây hình quả cầu luôn giống hệt nhau mọi lúc).
  const ikHandleGeoRef = useRef<THREE.SphereGeometry | null>(null);
  const ikHandleMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  // Hình học/vật liệu RIÊNG cho quả cầu "pole target" (điểm khuỷu tay) — màu khác hẳn (cyan) để phân biệt
  // ngay bằng mắt với quả cầu bàn tay (cam) khi cả 4 quả cầu (2 tay + 2 khuỷu) cùng hiện trong pose-edit.
  const ikPoleHandleGeoRef = useRef<THREE.SphereGeometry | null>(null);
  const ikPoleHandleMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  // Nhân vật NÀO đang ở chế độ "chỉnh dáng tay" (null = không có ai, 2 quả cầu tay của MỌI nhân vật đều
  // ẩn) — chỉ 1 nhân vật tại 1 thời điểm, giống pattern selectedPathIdRef/attachedGroupRef.
  const poseEditCharacterUrlRef = useRef<string | null>(null);
  // SỬA (lỗi thật phát hiện qua video user gửi: "chọn Motions và chỉnh, sau đó tắt đi, chọn di chuyển nhân
  // vật lại đứng lên, làm mất tư thế ngồi" — xảy ra NGAY SAU khi đã fix "đứng lên lúc đang chỉnh dáng" ở
  // trên) — root cause: fix TRƯỚC chỉ đóng băng mixer.update() trong lúc CÒN ĐANG ở chế độ chỉnh dáng IK
  // (poseEditCharacterUrlRef), nhưng fadeOut(0.2) gọi lúc vào chế độ đó (enterHandPoseMode ->
  // setCharacterMotion(url,null)) vẫn còn NẰM CHỜ dở dang (mixer.update() bị đóng băng nên fade không hề
  // tiến triển) — ngay khi THOÁT chế độ chỉnh dáng (mixer.update() được bỏ chặn lại), fade dở dang đó mới
  // thực sự "nổ ra", kéo nhân vật từ tư thế Ngồi+IK về thẳng bind pose đứng trong vòng 0.2s còn lại. Thêm 1
  // tập hợp RIÊNG lưu những nhân vật đang "đóng băng tư thế tuỳ chỉnh" (vào bằng enterHandPoseMode/
  // applyCustomPose/applyPoseData..., ra bằng setCharacterMotion với 1 clipName THẬT — xem 2 chỗ còn lại) —
  // khác hẳn poseEditCharacterUrlRef (chỉ đúng lúc ĐANG mở bảng chỉnh), tập hợp này VẪN giữ nguyên SAU KHI
  // đã thoát/đóng bảng, để loop() tiếp tục bỏ qua mixer.update() CHO TỚI KHI nhân vật đó được gán 1 Motion
  // mới thật sự (không áp dụng cho nút "Dừng" bình thường — "Dừng (về dáng đứng mặc định)" vẫn cần fade về
  // bind pose như thiết kế, nên KHÔNG thêm nhân vật vào tập hợp này khi dừng qua nút đó).
  const frozenPoseUrlsRef = useRef<Set<string>>(new Set());
  // Đang kéo ĐÚNG tay nào của nhân vật nào (null = không đang kéo) — đọc trong handlePointerMove để biết
  // áp kết quả kéo (applyIKHandDrag) cho đúng cánh tay nào.
  const ikDraggingRef = useRef<{
    characterUrl: string;
    limb: "arm" | "leg";
    side: "left" | "right";
    part: "hand" | "pole";
  } | null>(null);
  // SỬA (phản hồi thật user: "không chỉnh được cử động tay" — bỏ TransformControls, tự làm free-drag) —
  // mặt phẳng tưởng tượng LUÔN quay mặt về camera, chốt lại NGAY lúc bắt đầu kéo (đi qua đúng vị trí quả
  // cầu lúc đó) — mọi điểm chuột trong suốt lượt kéo được raycast lên mặt phẳng NÀY để ra vị trí 3D mới,
  // cùng kỹ thuật "drag tự do theo mặt phẳng" phổ biến ở các tool 3D đơn giản, không cần khớp trục X/Y/Z.
  const ikDragPlaneRef = useRef(new THREE.Plane());
  // Danh sách phẳng mọi quả cầu tay cầm IK hiện có trong scene (dựng lại mỗi lần rebuild mannequin) — dùng
  // để raycast riêng trong handlePointerDown (pickIKHandleAt), KHÔNG lẫn vào pickMannequinAt/path raycast
  // khác (những hàm đó không biết gì về quả cầu tay cầm này).
  const ikHandleMeshesRef = useRef<THREE.Mesh[]>([]);
  // Dáng tay đã LƯU + ĐẶT TÊN (session-only, mất khi tải lại trang — xem ghi chú Context ở plan: 2 câu hỏi
  // "CCD hay phân tích?"/"lưu đâu?" từng hỏi user không có câu trả lời, chọn tạm phương án đơn giản nhất
  // để làm trước) — key = tên pose, value = {tên khớp: quaternion [x,y,z,w]}. Chỉ lưu ĐÚNG 4 khớp có thể bị
  // IK đổi (UpperArm/LowerArm mỗi bên) — xem POSE_BONE_NAMES.
  // SỬA (phản hồi thật user: "khi mình tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — muốn bấm 1
  // dáng trong "Thư viện dáng" là TỰ THÊM đúng loại nhân vật (Nam/Nữ/Thanh niên/Trẻ em) rồi áp dáng lên,
  // không cần đặt nhân vật trước — nhưng dữ liệu dáng VỐN chỉ có góc khớp xương, không biết model nào đã
  // tạo ra nó) — lưu thêm `modelUrl` NGAY LÚC LƯU (đọc từ `characters` prop ứng với characterUrl đang
  // chỉnh), đi kèm `bones` trong CÙNG 1 giá trị, để sau này biết chính xác cần thêm model nào.
  const customPosesRef = useRef<Map<string, { modelUrl: string; bones: Record<string, [number, number, number, number]> }>>(new Map());
  // SỬA (xem lý do đầy đủ ở khai báo handleWheel bên dưới — khử lỗi "Unable to preventDefault inside
  // passive event listener") — ref tới khung bọc NGOÀI CÙNG (nơi trước đây gắn prop React onWheel), để gắn
  // listener "wheel" THẬT qua addEventListener({ passive: false }) thay vì qua React.
  const wheelMountRef = useRef<HTMLDivElement | null>(null);
  // SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: cụm 2 nút "vẽ path trên lưới 3D" + "phóng to toàn
  // màn hình" đặt sát cụm gizmo/Reset góc nhìn — đã hỏi rõ qua AskUserQuestion: bỏ nút thứ 2 (crosshair)
  // trong ảnh mẫu, CHỈ làm path + fullscreen) — pathModeRef (ref, đọc trong handlePointerDown mỗi lần
  // bấm chuột — cần đọc NGAY lúc sự kiện xảy ra, không chờ qua 1 vòng render) đi kèm pathModeActive (state,
  // chỉ để JSX nút tự tô màu/viền khi đang bật — UI thuần tuý, không ảnh hưởng logic bắt chuột). Mỗi lần
  // BẬT lại path mode (từ tắt sang bật) xoá path cũ, bắt đầu vẽ path MỚI — xem togglePathMode.
  const pathModeRef = useRef(false);
  const [pathModeActive, setPathModeActive] = useState(false);
  // SỬA (phản hồi thật user: "hiện tại mình mới chỉ cho vẽ 1 đường path, hãy cho vẽ không giới hạn") —
  // chuyển từ 1 path DUY NHẤT (pathPointsRef/pathGroupRef module-level cũ) sang 1 MAP nhiều path, mỗi path
  // tự giữ điểm/hình vẽ/transform/đích riêng (xem type PathState) — cho phép vẽ bao nhiêu path tuỳ ý, mỗi
  // path chọn/sửa/xoá độc lập, không còn path nào bị path khác "đè" lên nữa (trước đây togglePathMode xoá
  // sạch path cũ mỗi lần bấm "Vẽ path" lại). pathCounterRef chỉ dùng để đặt tên "Path 1/2/3..." tăng dần,
  // không tái sử dụng số cũ dù path đó đã bị xoá (tránh 2 path trùng tên "Path 1" gây nhầm trong list).
  const pathsRef = useRef<Map<string, PathState>>(new Map());
  const pathCounterRef = useRef(0);
  // path đang "selected" (bấm trúng 1 path đã lưu — xem selectWholePath) — thay cho pathSelectedRef boolean
  // cũ, giờ cần biết ĐÚNG path nào trong số nhiều path đang chọn, không còn chỉ là true/false.
  const selectedPathIdRef = useRef<string | null>(null);
  const [selectedPathId, setSelectedPathId] = useState<string | null>(null);
  // path đang ở submode vẽ/chỉnh (pathModeRef=true áp dụng cho ĐÚNG path nào) — khác selectedPathIdRef
  // (path "đã lưu, chỉ chọn để di chuyển/co giãn cả khối"), đối xứng với pathEditingIndexRef (chỉnh ĐÚNG
  // điểm nào trong path đang active).
  const activePathIdRef = useRef<string | null>(null);
  // SỬA (phản hồi thật user, gửi ảnh mẫu banner "Editing path / Save (Esc) / Cancel": "hiện tại mình
  // chưa có các nút như trên em tạo các nút này và ứng dụng của nó") — "ứng dụng" của path: nhân vật/camera
  // đã gán làm đích (targetUrl) của 1 path TỰ ĐI dọc theo đúng path đó (nội suy theo đường cong Catmull-Rom
  // đã lấy mẫu dày, quay mặt theo hướng di chuyển) — animState giữ tiến trình đi lại này, chạy trong loop()
  // render chính (xem updatePathAnimation), không cần rAF riêng.
  // SỬA tiếp (phản hồi thật user: "bỏ chức năng đi trên path đi, cái đó làm sau" rồi sau đó "hãy làm chức
  // năng di chuyển trên path" — làm lại, nối với nút Play animation/timeline đã có thay vì tự chạy ngay lúc
  // Save) — đổi từ 1 state DUY NHẤT (chỉ chạy được đúng 1 path/1 nhân vật tại 1 thời điểm) sang Map theo
  // pathId, cho phép NHIỀU path chạy cùng lúc (mỗi path có thể gán 1 nhân vật/camera khác nhau làm đích).
  // `playing` tách riêng khỏi việc entry có tồn tại hay không — để Dừng (setPathPlaybackActive(false)) chỉ
  // TẠM DỪNG tại đúng vị trí đang đi dở (không bị snap ngược về điểm đầu), Phát lại tiếp tục đúng chỗ đó
  // (cộng dồn elapsedMs qua motionDelta mỗi khung hình, không dùng mốc thời gian tuyệt đối performance.now()
  // — tránh phải tính toán lại offset lúc resume).
  const pathAnimRef = useRef<
    Map<
      string,
      {
        playing: boolean;
        group: THREE.Group;
        url: string;
        points: THREE.Vector3[];
        cumulative: number[];
        total: number;
        elapsedMs: number;
        duration: number;
      }
    >
  >(new Map());
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: "click an anchor, then drag the gizmo to move it"
  // — đúng hành vi cần có: bấm 1 chấm KHÔNG kéo tự do theo mặt sàn, mà HIỆN 1 tay cầm XYZ chuẩn (giống
  // hệt tay cầm di chuyển nhân vật) ngay tại chấm đó, kéo tay cầm mới thực sự di chuyển điểm — TransformControls
  // RIÊNG (không dùng chung với transformControlsRef của nhân vật, tránh xung đột lúc cả 2 cùng tồn tại),
  // gắn vào 1 Object3D rỗng (pathPointDummyRef) đặt tại đúng toạ độ điểm đang chỉnh.
  const pathPointControlsRef = useRef<TransformControls | null>(null);
  const pathPointDummyRef = useRef<THREE.Object3D | null>(null);
  const pathEditingIndexRef = useRef<number | null>(null);
  // SỬA (phản hồi thật user: "nhấp vào bất cứ điểm nào trên đường vừa vẽ nó cũng sáng lên và tay cầm di
  // chuyển cũng hiện lên — lúc này ta có thể di chuyển [cả path]; còn muốn chỉnh sửa phải bấm nút Editing
  // path phía trên, sau đó mới chọn vào các dấu chấm tròn") — tách riêng 2 cấp tương tác với 1 path ĐÃ
  // LƯU: (1) "selected" — bấm trúng path (ở bất kỳ đâu dọc đường vẽ, không chỉ đúng tâm 1 chấm) thì CẢ
  // path sáng lên + hiện tay cầm di chuyển CẢ KHỐI (pathMoveControls, xem selectWholePath); (2) "editing"
  // (pathModeRef, submode cũ) — chỉ vào được qua nút "Editing path" hiện lúc đang selected, lúc đó mới
  // bấm được từng chấm tròn để chỉnh riêng lẻ (pathPointControls, không đổi so với trước).
  const pathMoveControlsRef = useRef<TransformControls | null>(null);
  const pathMoveDummyRef = useRef<THREE.Object3D | null>(null);
  const pathMoveLastPosRef = useRef(new THREE.Vector3());
  // true khi đang editing vì VỪA bấm "Vẽ path" để vẽ path MỚI từ đầu (Cancel phải XOÁ sạch, hành vi cũ) —
  // false khi editing vì bấm nút "Editing path" trên 1 path ĐÃ LƯU có sẵn (Cancel không được xoá path đã
  // lưu, chỉ đơn giản thoát submode) — xem togglePathMode/enterEditPathSubmode/cancelPathMode.
  const pathEditIsNewDrawRef = useRef(true);
  // SỬA (phản hồi thật user: panel "Apply to / Select target / Select from viewport" kiểu topview.ai —
  // "hãy làm 2 cái này") — nhân vật ĐÍCH do khách gán cho path hiện tại (qua dropdown hoặc bấm trực tiếp
  // trong khung 3D), ưu tiên dùng khi Save thay vì nhân vật đang gắn gizmo lúc đó (xem savePathMode).
  // pathTargetPickModeRef bật tạm khi bấm "Select from viewport" — cú bấm chuột TIẾP THEO trong khung 3D
  // (bất kỳ đâu, không cần đang chọn path) trúng nhân vật nào thì gán luôn nhân vật đó (xem đầu
  // handlePointerDown), rồi tự tắt lại.
  // SỬA (nhiều path) — "Select from viewport" giờ phải nhớ ĐANG gán đích cho path nào (path đang chọn lúc
  // bấm nút), không còn 1 slot toàn cục duy nhất — xem enterPathTargetPickMode/handlePointerDown.
  const pathTargetPickPendingIdRef = useRef<string | null>(null);
  const pathTargetPickModeRef = useRef(false);
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select target"/"Select from
  // viewport") — y hệt pathTargetPickModeRef/pathTargetPickPendingIdRef ở trên nhưng dành cho Look-at của
  // CAMERA: bấm "Select from viewport" ở panel Look-at rồi bấm TRÚNG 1 nhân vật/camera khác trong khung 3D
  // thì camera đó tự nhắm vào đúng vị trí vật vừa bấm (xem enterCameraLookAtTargetPickMode/handlePointerDown).
  const cameraLookAtPickPendingIdRef = useRef<string | null>(null);
  const cameraLookAtPickModeRef = useRef(false);
  // SỬA (phản hồi thật user: gửi video tham khảo topview.ai — "Place on object" đúng kiểu nên làm: bấm nút
  // → hiện banner "Chọn 1 vật để đặt lên" → bấm TRÚNG 1 vật bất kỳ trong khung 3D → vật đang chọn TỰ DỊCH
  // CHUYỂN hẳn sang đúng vị trí X/Z của vật đích rồi nâng lên đúng mặt trên — khác hẳn cách cũ (phải tự kéo
  // chồng lên trước rồi mới bấm nút, dễ trật). Cùng pattern pathTargetPickModeRef ở trên — pendingId nhớ
  // ĐANG đặt vật nào, modeRef bật tạm chờ đúng 1 cú bấm tiếp theo (xem enterPlaceOnObjectPickMode/
  // handlePointerDown) — thêm state React (không chỉ ref) vì cần hiện banner JSX theo trạng thái này.
  const placeOnObjectPickPendingUrlRef = useRef<string | null>(null);
  const [placeOnObjectPickUrl, setPlaceOnObjectPickUrl] = useState<string | null>(null);
  // SỬA (phản hồi thật user: "mình chỉ lấy 1 tay kéo cho nhân vật làm tay kéo chung thôi em, bên path
  // cũng có chức năng kéo to nhỏ" — path giờ có thêm 3 ô vuông mid-shaft giống hệt nhân vật (dùng lại
  // buildMoveMidHandles(), xem effect dựng scene), bám theo pathMoveControls/pathMoveDummyRef thay vì
  // gizmoHandleRef — kéo 1 ô vuông co/giãn CẢ path quanh tâm (centroid) theo đúng trục đó, cùng pattern
  // beginScaleDrag/applyScaleDrag của nhân vật nhưng tác động lên pathPointsRef thay vì group.scale (path
  // không có 1 object .scale duy nhất — "co giãn" ở đây nghĩa là dời từng điểm ra xa/gần tâm hơn).
  const pathMoveMidHandlesRef = useRef<THREE.Group | null>(null);
  // SỬA (nhiều path) — thêm field pathId: đang co/giãn ĐÚNG path nào (path "selected" lúc bắt đầu kéo),
  // để applyPathScaleDrag biết tra đúng PathState mà ghi lại điểm/transform, không còn 1 path toàn cục.
  const pathScaleDragRef = useRef<{
    dragging: boolean;
    pathId: string;
    axis: "x" | "y" | "z";
    startX: number;
    centroid: THREE.Vector3;
    snapshotPoints: THREE.Vector3[];
    startScale: number;
    // SỬA (phản hồi thật user, gửi ảnh Nam_1 đứng lệch hẳn khỏi path sau khi co giãn: path đã gắn nhân
    // vật/camera làm đích (targetUrl) nhưng kéo CO GIÃN path (3 ô vuông mid-shaft) trước đây chỉ đổi
    // path.points, không đụng tới group thật — snapshot vị trí group TRƯỚC lượt kéo này, để
    // applyPathScaleDrag áp ĐÚNG công thức co giãn quanh centroid (giống hệt cách path.points được co
    // giãn) lên group đó, giữ nó luôn khớp đúng tỉ lệ mới của path.
    targetGroup: THREE.Group | null;
    targetSnapshot: THREE.Vector3 | null;
  }>({
    dragging: false,
    pathId: "",
    axis: "x",
    startX: 0,
    centroid: new THREE.Vector3(),
    snapshotPoints: [],
    startScale: 1,
    targetGroup: null,
    targetSnapshot: null,
  });
  // SỬA (phản hồi thật user, gửi ảnh mẫu nút phóng to ⛶) — bật/tắt Fullscreen API THẬT của trình duyệt
  // trên ĐÚNG khung chứa wheelMountRef (div gốc bọc TOÀN BỘ khung 3D + mọi overlay nổi bên trong, bao gồm
  // chính 2 nút path/fullscreen này) — vào fullscreen vẫn bấm thoát lại được từ chính nút đó, không mất
  // quyền điều khiển. isFullscreen đồng bộ qua sự kiện "fullscreenchange" (xem effect riêng bên dưới) để
  // bắt đúng cả trường hợp khách bấm phím Esc thoát fullscreen trực tiếp (không qua nút của mình).
  const [isFullscreen, setIsFullscreen] = useState(false);
  // SỬA (phản hồi thật user: "chưa ghi được" — lỗi thật: ô "Đặt tên dáng"/nút "Lưu dáng" chỉ nằm ở sidebar
  // TRÁI (ThreeDBuilderClient.tsx, tab "Motions") — khi khách bấm "Phóng to toàn màn hình" (Fullscreen API
  // CHỈ trùm đúng wheelMountRef, xem khai báo isFullscreen ở trên — sidebar trái nằm NGOÀI component này,
  // biến mất hẳn khỏi màn hình lúc fullscreen) hoặc thu gọn sidebar, không còn cách nào gõ tên/bấm lưu
  // được nữa dù 4+4 quả cầu IK vẫn kéo bình thường. Thêm Ô LƯU DÁNG RIÊNG, nổi NGAY trong khung 3D (nằm
  // trong wheelMountRef nên LUÔN còn trong mọi chế độ, kể cả fullscreen) — gọi thẳng saveCurrentPoseAs đã
  // có sẵn trong chính component này, không cần thêm prop nào từ cha.
  const [floatingPoseNameDraft, setFloatingPoseNameDraft] = useState("");
  // Flash "✓ Đã lưu" ngắn trên nút sau khi lưu — ô lưu nổi này không có danh sách dáng đã lưu đi kèm (xem
  // panel sidebar để xem/áp/xoá), nên cần phản hồi tức thì để khách biết chắc đã lưu, không phải bấm hụt.
  const [floatingPoseSavedFlash, setFloatingPoseSavedFlash] = useState(false);
  // SỬA (phản hồi thật user: "chưa có nút chỉnh cho tay nắm" — 2 thanh trượt "Nắm tay" ĐÃ có trong sidebar
  // trái (ThreeDBuilderClient.tsx, tab Motions), nhưng nằm tít dưới cùng (sau cả lưới 8 nút động tác) —
  // đo thật bằng getBoundingClientRect() xác nhận ở cửa sổ 1280×800 nó nằm NGAY SÁT mép dưới (704-720px/
  // 800px cao), cửa sổ app thật của khách nhiều khả năng thấp hơn 800px nên bị khuất hẳn dưới fold, y hệt
  // lớp lỗi "chưa ghi được" trước đó (Lưu dáng bị khuất lúc fullscreen) — cùng cách khắc phục: thêm 2
  // thanh trượt NỔI NGAY trong khung 3D (luôn trong tầm mắt, không phụ thuộc sidebar cuộn tới đâu), gọi
  // thẳng setHandGrip.
  // SỬA (phản hồi thật user: gửi ảnh khoanh đỏ "Nắm tay T/P" nổi + ghi chú "Bỏ") — bỏ hẳn bản nổi 2 thanh
  // trượt này (trùng lặp sau khi chuyển "Chỉnh dáng toàn thân (IK)" lên đầu panel Motions bên sidebar).
  // SỬA (phản hồi thật user: gửi ảnh khoanh đỏ VỊ TRÍ MỚI bên trong khung 3D + "chuyển vị trí chức năng
  // chỉnh dáng toàn thân sang ô màu đỏ") — đổi ý: chuyển HẲN "Nắm tay"/"Khớp hông"/"Khớp cổ" (tiêu đề +
  // hướng dẫn + toàn bộ thanh trượt) từ sidebar trái SANG LẠI 1 bảng NỔI trong khung 3D, nhưng lần này ở
  // VỊ TRÍ MỚI user chỉ định (cạnh phải, cao hơn hẳn ô Nắm tay cũ, xem className bảng floatingBodyControls
  // bên dưới) chứ không phải góc nhỏ bottom-right như bản cũ đã bỏ — khác bản cũ ở chỗ bảng mới CHIẾM TRỌN
  // chức năng (gồm cả khớp hông/cổ, sidebar không còn giữ bản sao nào), không phải phiên bản rút gọn/trùng
  // lặp. State lưu riêng theo characterUrl (Map), y hệt floatingHandGripRef trước đây.
  const floatingHandGripRef = useRef<Map<string, { left: number; right: number }>>(new Map());
  const floatingBodyJointRef = useRef<
    Map<string, { hip: { lean: number; bend: number; twist: number }; neck: { lean: number; bend: number; twist: number } }>
  >(new Map());
  // THÊM (phản hồi thật user: "cho vào ô chỉnh dáng toàn thân" — trước đó làm riêng 1 panel chỉ hiện khi
  // bấm trúng chấm cam bàn chân, user muốn gộp LUÔN vào bảng nổi này cho đỡ phải đi tìm/bấm đúng chấm nhỏ —
  // xoá hẳn panel riêng đó, xem lịch sử sửa onIKHandleSelect) — độ (không phải radian, quy đổi lúc gọi
  // setFootAnglePose), y hệt floatingHandGripRef/floatingBodyJointRef ở trên.
  const floatingFootAdjustRef = useRef<
    Map<string, { left: { bend: number; twist: number }; right: { bend: number; twist: number } }>
  >(new Map());
  // SỬA (phản hồi thật user: "khi lưu vào máy tính thì lưu vào ổ D hay ổ C" — làm rõ: trình duyệt KHÔNG
  // cho web tự ý ghi file vào 1 ổ đĩa chỉ định, chỉ có 2 cách THẬT: localStorage (ẩn, không chọn được nơi
  // lưu) hoặc tải file .json qua hộp thoại "Save As" của trình duyệt (user tự chọn nơi lưu) — user chọn
  // cách 2, rồi sau đó gộp luôn vào nút "Lưu dáng" (xem SỬA bên dưới) nên không còn cần input file ẩn để
  // "Tải dáng lên" nữa — đã xoá hẳn importPoseFileInputRef từng khai báo ở đây.
  // SỬA (phản hồi thật user: gửi ảnh khoanh đỏ bảng nổi + "hiện tại mình đang lưu dáng vào DB database
  // cùng trong mục với khách là không nên, trong mục này chỉ dành cho khách thôi") — bỏ HẲN nút "Lưu DB
  // (Admin)" + form đăng nhập + danh sách dáng admin khỏi bảng nổi này (từng thêm ở đây, xem lịch sử sửa
  // "2. Lưu dáng vào database") — bảng nổi trong khung 3D là nơi MỌI KHÁCH đều thấy, không nên trộn chức
  // năng admin-only vào chung 1 chỗ với khách thường. Chức năng lưu dáng vào database giờ chuyển hẳn sang
  // trang riêng app/admin/poses/page.tsx (admin tự tải file .json lên từ đó, không thao tác trong
  // /3d-builder nữa).
  // SỬA (phản hồi thật user: "mình chỉ cần 2 nút thôi: 1 là nút đặt tên, 2 là nút lưu") — gộp HẲN "Lưu
  // dáng" (session-local) VÀ "Tải xuống dáng" (Save As) thành 1 nút DUY NHẤT — xem onClick "Lưu dáng" bên
  // dưới — bảng nổi giờ chỉ còn đúng 2 phần tử: ô "Đặt tên dáng" + nút "Lưu dáng".
  // SỬA (phản hồi thật user: "hiện tại mình chưa có nút gộp nhiều nhân vật lại, khi muốn lưu dáng của
  // nhiều nhân vật 1 lúc thì không được" — xác nhận qua AskUserQuestion: bật 1 nút "Chọn nhiều" rồi bấm
  // lần lượt từng nhân vật để thêm/bớt khỏi nhóm, KHÔNG dùng Shift+click) — multiSelectModeRef bật/tắt chế
  // độ này (xem nút nổi mới + handlePointerDown: lúc bật, bấm trúng nhân vật KHÔNG còn chọn/gắn gizmo như
  // bình thường nữa mà chỉ toggle có/không trong nhóm). multiSelectedUrlsRef giữ ĐÚNG THỨ TỰ đã bấm (không
  // phải Set) vì lúc "Áp dụng nhóm" cần khớp lại ĐÚNG thứ tự đó với thứ tự đã lưu lúc "Lưu dáng nhóm" (dáng
  // lưu không gắn theo URL nhân vật cụ thể — nhân vật có thể bị xoá/dựng lại khác URL — nên chỉ còn cách
  // khớp theo VỊ TRÍ trong danh sách, giống hệt cách saveCurrentPoseAs/applyCustomPose đã làm cho 1 nhân
  // vật, giờ nhân rộng ra N nhân vật). groupPosesRef: tên dáng nhóm -> mảng snapshot bone, 1 phần tử/nhân
  // vật, ĐÚNG THỨ TỰ lúc lưu.
  const [multiSelectActive, setMultiSelectActive] = useState(false);
  const multiSelectModeRef = useRef(false);
  const [multiSelectedUrls, setMultiSelectedUrls] = useState<string[]>([]);
  const multiSelectedUrlsRef = useRef<string[]>([]);
  const groupPosesRef = useRef<Map<string, Record<string, [number, number, number, number]>[]>>(new Map());
  const [groupPoseNames, setGroupPoseNames] = useState<string[]>([]);
  const [groupPoseNameDraft, setGroupPoseNameDraft] = useState("");
  // SỬA (phản hồi thật user: "bấm nút lưu không lưu vào đâu được" — thực ra VẪN lưu được, chỉ là danh sách
  // dáng nhóm đã lưu nằm NGAY SÁT MÉP DƯỚI của bảng IK (bảng cao theo khung 3D, màn hình thấp thì bị khuất
  // hẳn, y hệt lớp lỗi "Nắm tay"/"Lưu dáng" khuất fold đã gặp trước đó) — nút "Lưu dáng" 1 nhân vật đã có
  // flash "✓ Đã lưu" ngay tại nút để không cần thấy danh sách mới biết chắc đã lưu, nút "Lưu" dáng NHÓM
  // trước đây chưa có, thêm vào đây cho nhất quán).
  const [groupPoseSavedFlash, setGroupPoseSavedFlash] = useState(false);
  // SỬA (phản hồi thật user: gửi ảnh mẫu gizmo trục X/Y/Z tự xoay theo góc camera, kiểu Blender/phần mềm
  // CAD, kèm nút "Reset view" — xác nhận qua AskUserQuestion: muốn bản TỰ XOAY THEO CAMERA THẬT, không
  // phải bản tĩnh) — mount riêng cho mini-scene gizmo (renderer/scene/camera THỨ HAI, độc lập hoàn toàn
  // với renderer chính, xem useEffect dựng gizmo bên dưới).
  const gizmoMountRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  // SỬA (phản hồi thật user: "khi áp dụng đèn bóng không đúng theo trong ánh sáng") — tham chiếu tới
  // đúng 3 object đèn thật trong scene, để effect applyLightSettings (phụ thuộc prop lightSettings) sửa
  // trực tiếp màu/vị trí/cường độ CÙNG đèn đang đổ bóng, thay vì modal "Thiết lập ánh sáng mới" chỉ lưu
  // vào state component cha rồi không đụng gì tới scene thật (lỗi gốc khiến bóng không khớp ánh sáng).
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const dirLightRef = useRef<THREE.DirectionalLight | null>(null);
  const extraLightsGroupRef = useRef<THREE.Group | null>(null);
  // SỬA (phản hồi thật user: "khi áp dụng đèn bóng không đúng theo trong ánh sáng") — effect ÁP DỤNG
  // THẬT settings từ modal "Thiết lập ánh sáng mới" vào scene — trước đây modal chỉ "Áp dụng" vào state
  // component cha (lightSettings), KHÔNG hề có đường dây nào chạm tới dirLight/ambientLight thật trong
  // Three.js, nên đèn luôn đứng yên ở vị trí mặc định (1,3,2) bất kể khách chỉnh gì, khiến bóng đổ sai
  // hướng so với quả cầu ánh sáng hiển thị trong modal. Công thức toạ độ cầu (azimuth/elevation -> x,y,z)
  // CỐ Ý lặp lại ĐÚNG công thức sphericalToPosition trong LightSphereModal.tsx để hướng đèn ở đây khớp
  // đúng hướng quả cầu khách thấy trong modal (left/right/front/back/top/bottom nhất quán 2 nơi).
  // lightSettings rỗng/null (khách chưa từng mở modal) — GIỮ NGUYÊN đèn mặc định set cứng lúc dựng scene,
  // không đổi hành vi với khách chưa chạm tới tính năng này.
  useEffect(() => {
    const ambientLight = ambientLightRef.current;
    const dirLight = dirLightRef.current;
    const extraGroup = extraLightsGroupRef.current;
    if (!ambientLight || !dirLight || !extraGroup) return;
    while (extraGroup.children.length > 0) {
      const child = extraGroup.children[0];
      extraGroup.remove(child);
      (child as THREE.Light).dispose?.();
    }
    if (!lightSettings || lightSettings.length === 0) {
      ambientLight.color.set(0xffffff);
      ambientLight.intensity = 1.1;
      dirLight.color.set(0xffffff);
      dirLight.intensity = 1.2;
      dirLight.position.set(1, 3, 2);
      dirLight.shadow.radius = 1;
      return;
    }
    // SỬA (test thật trên trình duyệt: chọn "Bên trái"/"Phải" (elevation=0, xem LIGHT_QUICK_POSITIONS)
    // — đèn nằm ĐÚNG NGANG mặt sàn (y=0), bóng kéo dài gần như VÔ TẬN/biến mất hẳn khỏi khung nhìn, vì
    // shadow camera orthographic nhìn gần như song song mặt đất) — kẹp elevation tối thiểu 20° khi tính
    // VỊ TRÍ đèn cho mục đích đổ bóng, chỉ ảnh hưởng độ cao đèn (vẫn giữ đúng hướng trái/phải/trước/sau
    // theo azimuth khách chọn), đủ để bóng đổ có độ dài hữu hạn, nhìn thấy được, giống ánh nắng xiên thật
    // thay vì ánh sáng rạng đông/hoàng hôn gần như nằm ngang.
    const MIN_ELEVATION = THREE.MathUtils.degToRad(20);
    const clampElevationForShadow = (elevation: number) =>
      elevation === 0 ? MIN_ELEVATION : Math.sign(elevation) * Math.max(Math.abs(elevation), MIN_ELEVATION);
    const sphericalToLightPosition = (azimuth: number, elevation: number, radius: number) => {
      const y = radius * Math.sin(elevation);
      const r = radius * Math.cos(elevation);
      const x = r * Math.sin(azimuth);
      const z = r * Math.cos(azimuth);
      return new THREE.Vector3(x, y, z);
    };
    const DIST = 4;
    const [primary, ...rest] = lightSettings;
    dirLight.position.copy(sphericalToLightPosition(primary.azimuth, clampElevationForShadow(primary.elevation), DIST));
    const primaryColor = primary.color || "#ffffff";
    dirLight.color.set(primaryColor);
    const primaryIntensity = (THREE.MathUtils.clamp(primary.brightness, 0, 100) / 50) * 1.2;
    dirLight.intensity = primaryIntensity;
    // spread (0-100, "lan toả") -> độ mềm viền bóng (shadow.radius chỉ có tác dụng với PCFShadowMap/
    // PCFSoftShadowMap, đúng loại renderer.shadowMap.type đã bật — xem effect dựng renderer phía trên).
    dirLight.shadow.radius = (THREE.MathUtils.clamp(primary.spread, 0, 100) / 100) * 8 + 1;
    ambientLight.color.set(primaryColor);
    ambientLight.intensity = primaryIntensity * 0.9;
    for (const extra of rest) {
      const light = new THREE.DirectionalLight(
        new THREE.Color(extra.color || "#ffffff"),
        (THREE.MathUtils.clamp(extra.brightness, 0, 100) / 50) * 1.2
      );
      light.position.copy(sphericalToLightPosition(extra.azimuth, extra.elevation, DIST));
      extraGroup.add(light);
    }
  }, [lightSettings]);
  // Raycast tìm nhân vật bị bấm trúng (xem pickMannequinAt/handlePointerDown) — bấm trúng LUÔN gắn gizmo
  // TransformControls ngay (không còn kiểu "kéo xoay tại chỗ" thô sơ cũ nữa). Dùng chung cho cả
  // pickRotateRingAt — SỬA (phản hồi thật user: "bỏ mũi tên...tạo 2 đường màu đỏ và xanh" — 2 cung
  // đỏ/xanh dương đổi từ ống Mesh dày sang THREE.Line mảnh, xem buildFixedArcHandle) — Line mặc định
  // ngưỡng bắt trúng (Line.threshold) rất nhỏ/khó bấm vì không còn "độ dày" vật lý như Mesh, phải tăng
  // ngưỡng lên thủ công mới bấm trúng dễ dàng được.
  const raycasterRef = useRef(
    (() => {
      const rc = new THREE.Raycaster();
      rc.params.Line = { threshold: 0.3 };
      return rc;
    })()
  );
  // SỬA (phản hồi thật user: "muốn xoay 3d chỉ cần giữ chuột phải và trái là xoay" — orbit giờ LUÔN bật,
  // không còn là 1 "chế độ" riêng phải bật/tắt nữa, xem updateCamera/handlePointerDown) — các ref dưới
  // đây vẫn giữ nguyên (azimuth/pitch/distance quanh INSPECT_TARGET, điều khiển bằng kéo chuột/lăn chuột),
  // chỉ bỏ state bật/tắt inspectMode vì không cần phân nhánh theo chế độ nữa.
  const INSPECT_TARGET_DEFAULT = { x: 0, y: 0.4, z: -2.3 }; // trùng điểm ngắm mặc định, xem updateCamera bên dưới
  // SỬA (phản hồi thật user: "chuột trái xoay, chuột phải di chuyển lưới 3D có thể kéo cả 3D" — điểm ngắm
  // orbit giờ phải DI CHUYỂN được (pan) theo chuột phải, không còn là hằng số cố định như trước — đổi
  // sang useRef<Vector3> để applyPanDrag (xem handlePointerMove) ghi đè được, mọi nơi đọc INSPECT_TARGET.x/
  // y/z cũ đổi thành inspectTargetRef.current.x/y/z.
  const inspectTargetRef = useRef(
    new THREE.Vector3(INSPECT_TARGET_DEFAULT.x, INSPECT_TARGET_DEFAULT.y, INSPECT_TARGET_DEFAULT.z)
  );
  // SỬA (phản hồi thật user, gửi ảnh mẫu khối cầu 3 vòng: "khối cầu luôn phải có góc nhìn thế này" — xoay
  // góc nhìn mặc định sang phải 1 chút (azimuth > 0) để khối cầu hiện ra đúng kiểu ảnh mẫu (vòng xanh lá to
  // tròn, xanh dương/đỏ rõ 2 elip) ngay khi vào trang — KHÔNG đụng tới toạ độ trục X/Y/Z thật của gizmo hay
  // công thức xoay, chỉ đổi góc camera mặc định.
  // SỬA (phản hồi thật user: "đường tròn màu đỏ đang bị camera chiếu thẳng chỉ cho ra 1 đường thẳng, cho
  // camera xoay lệch sang bên phải 1 chút" — vòng đỏ (trục X world cố định, xem updateGizmoBillboard) vẫn
  // còn gần như edge-on ở azimuth 20°, tăng thêm lên 35° để nhìn xéo rõ hơn, không còn dẹt thành 1 đường.
  // SỬA (phản hồi thật user: "hiện tại mình đang để reset, hãy zoom to thêm chút nữa" rồi "to full khoảng
  // giữa khu vực làm việc" — nhân vật trông nhỏ, lọt thỏm giữa lưới trống khi mới vào trang/bấm "Reset góc
  // nhìn") — giảm distance mặc định (khoảng cách camera) 6.72 -> 5.4 -> 4, giữ nguyên azimuth/pitch (không
  // đổi góc nhìn, chỉ tiến gần lại thêm nữa cho nhân vật lấp gần kín chiều cao khung làm việc).
  // SỬA LẦN 2 (phản hồi thật user: "to thêm") — giảm tiếp 4 -> 3.2, gần sát MIN_DIST=3 (giới hạn zoom gần
  // nhất, xem handleWheel) — không hạ thấp hơn nữa để còn chừa biên độ zoom tay vào gần hơn khi cần.
  const INSPECT_DEFAULTS = { azimuth: (35 * Math.PI) / 180, pitch: (43.2 * Math.PI) / 180, distance: 3.2 }; // khớp đúng góc nhìn mặc định
  const inspectAzimuthRef = useRef(INSPECT_DEFAULTS.azimuth);
  const inspectPitchRef = useRef(INSPECT_DEFAULTS.pitch);
  const inspectDistanceRef = useRef(INSPECT_DEFAULTS.distance);
  // SỬA (phản hồi thật user, gửi ảnh mẫu thêm preset "Dutch angle") — góc nghiêng (roll) quanh trục ngắm,
  // riêng biệt khỏi azimuth/pitch (2 trục đó không tạo được hiệu ứng nghiêng ngang đặc trưng kiểu phim) —
  // xem updateCamera (áp dụng cho camera xem trước chính) và setCameraView (áp dụng cho vật thể camera +
  // ảnh xem trước panel phải).
  const inspectRollRef = useRef(0);
  // SỬA (phản hồi thật user, 2 ảnh mẫu "Enter camera view"/"Exit camera view (Esc)") — khi đang "đứng
  // trong" 1 camera cụ thể, camera.current (orbit viewport) = HOÀN TOÀN vị trí/hướng của camera đó, khoá
  // kéo-chuột-xoay thường — null nghĩa là đang ở chế độ orbit tự do như cũ. savedOrbitRef lưu lại y nguyên
  // az/pitch/dist/roll TRƯỚC KHI vào, để "Exit camera view" trả về ĐÚNG góc nhìn cũ (không phải reset về
  // mặc định) — xem enterCameraView/exitCameraView/updateCamera.
  const cameraViewActiveRef = useRef<THREE.Group | null>(null);
  const savedOrbitRef = useRef<{ az: number; pitch: number; dist: number; roll: number } | null>(null);
  // SỬA (phản hồi thật user, gửi ảnh mẫu nút "Control camera") — bật lên thì kéo chuột/lăn chuột trong lúc
  // "Enter camera view" sẽ xoay/zoom TRỰC TIẾP đúng camera đang xem (mặc định đang KHOÁ hẳn, xem
  // updateCamera/handlePointerDown/handleWheel) — tham số quỹ đạo RIÊNG (không dùng chung inspectAzimuthRef
  // của orbit tự do, vì camera giờ orbit quanh ĐIỂM NHẮM của chính nó, không phải INSPECT_TARGET cố định).
  const cameraViewControlRef = useRef(false);
  const controlledOrbitRef = useRef<{ target: THREE.Vector3; az: number; pitch: number; dist: number } | null>(null);
  const controlDragRef = useRef<{ dragging: boolean; startX: number; startY: number; startAzimuth: number; startPitch: number }>({
    dragging: false,
    startX: 0,
    startY: 0,
    startAzimuth: 0,
    startPitch: 0,
  });
  const orbitDragRef = useRef<{ dragging: boolean; startX: number; startY: number; startAzimuth: number; startPitch: number }>({
    dragging: false,
    startX: 0,
    startY: 0,
    startAzimuth: 0,
    startPitch: 0,
  });
  // SỬA (phản hồi thật user: "chuột trái xoay, chuột phải di chuyển lưới 3D") — trạng thái kéo PAN riêng
  // (chuột phải), tách khỏi orbitDragRef (chuột trái, chỉ đổi azimuth/pitch) — pan đổi điểm ngắm 3D thật
  // (inspectTargetRef), xem applyPanDrag trong handlePointerMove.
  const panDragRef = useRef<{ dragging: boolean; startX: number; startY: number; startTarget: THREE.Vector3 }>({
    dragging: false,
    startX: 0,
    startY: 0,
    startTarget: new THREE.Vector3(),
  });
  // SỬA (phản hồi thật user: "khi nhấp chuột trái vào nhân vật cho mũi tên vector để di chuyển" — bấm
  // trúng nhân vật LUÔN gắn ngay gizmo TransformControls, không cần bật chế độ gì trước, xem
  // handlePointerDown) — showY=false, chỉ cho kéo ngang mặt đất X/Z, không kéo lên trời được (đúng ràng
  // buộc nhân vật luôn đứng trên sàn). draggingTransformRef để tạm NGƯNG effect dựng lại mannequin (bên
  // dưới) trong lúc đang kéo — nếu không ngưng, mỗi lần gọi onCharacterMove cập nhật locationPositions ở
  // component cha sẽ làm characters đổi reference, effect dựng lại chạy lại, PHÁ HUỶ đúng group đang gắn
  // gizmo giữa chừng cú kéo.
  const transformControlsRef = useRef<TransformControls | null>(null);
  const draggingTransformRef = useRef(false);
  const attachedCharacterUrlRef = useRef<string | null>(null);
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview") — vật thể camera THẬT hiện trong khung
  // 3D chính khi chọn 1 góc máy ở tab "Cameras" (xem setCameraView bên dưới), cộng 1 camera RIÊNG (không
  // thêm vào scene graph, chỉ dùng để render) đặt CÙNG vị trí/hướng với vật thể đó — renderer preview ở
  // panel phải dùng chính camera này để render ra đúng ảnh "camera đang quay được".
  const previewCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  // SỬA (phản hồi thật user: "khi có dòng chữ Camera preview, di chuyển vài lần là xuất hiện lỗi màn hình
  // đen" — trước đây renderer preview này có VÒNG LẶP requestAnimationFrame RIÊNG, độc lập hoàn toàn với
  // vòng lặp của renderer CHÍNH (khung 3D giữa màn hình), dù cả 2 cùng đọc/ghi CHUNG 1 sceneRef.current —
  // preview loop TẠM ẨN mọi vật thể camera (c.visible=false) để render xong rồi mới trả lại visible=true;
  // vì 2 vòng lặp chạy requestAnimationFrame ĐỘC LẬP, không có gì đảm bảo thứ tự, nên vòng lặp CHÍNH hoàn
  // toàn có thể render ĐÚNG NGAY LÚC vật thể camera đang bị ẩn tạm — kéo/di chuyển camera liên tục (tạo
  // nhiều khung hình/giây ở cả 2 renderer) làm xác suất trúng đúng khoảnh khắc "đang ẩn" tăng lên theo số
  // lần thao tác, khớp đúng mô tả "di chuyển vài lần là bị". Dọn hẳn race-condition này bằng cách gộp render
  // preview vào CHUNG 1 vòng lặp với renderer chính (xem loop() ở effect dựng scene chính bên dưới) —
  // previewRenderRef giữ hàm render do effect mount canvas preview cung cấp, gọi NGAY SAU renderer.render()
  // chính mỗi khung hình, đảm bảo 2 lần render luôn chạy TUẦN TỰ, không bao giờ chồng chéo thời điểm ẩn/hiện
  // vật thể camera.
  const previewRenderRef = useRef<(() => void) | null>(null);
  // SỬA (phản hồi thật user: "cho vector di chuyển này lên ngang hông của người" — TransformControls gắn
  // thẳng vào group nhân vật trước đây vẽ tay cầm ngay tại CHÂN (group.position luôn ở y=0, xem effect
  // dựng mannequin) vì đó là gốc toạ độ group) — không gắn trực tiếp vào group nữa, mà gắn vào 1
  // "handle" rỗng (Object3D không có hình, chỉ dùng làm điểm neo) đặt cao hơn group đúng bằng
  // HIP_HEIGHT_FRACTION chiều cao nhân vật, giữ group lại để biết object nào đang được NHẮM (đọc/ghi vị
  // trí thật) — objectChange/dragging-changed đọc toạ độ X/Z từ handle (không đổi theo chiều cao nên vẫn
  // đúng vị trí mặt đất) rồi tự đồng bộ NGƯỢC sang group.position để nhân vật thật di chuyển theo.
  const gizmoHandleRef = useRef<THREE.Object3D | null>(null);
  const attachedGroupRef = useRef<THREE.Group | null>(null);
  // SỬA (phản hồi thật user: "chọn nhân vật thì tay kéo hiện lên, chọn động tác thì nhân vật chuyển động
  // và tay kéo tắt đi, bấm lại vào nhân vật thì tay kéo hiện lại VÀ hiện thêm bảng thông số nổi cạnh nhân
  // vật để chỉnh") — 2 cờ trạng thái riêng cho nhân vật ĐANG CHỌN (attachedGroupRef):
  // - gizmoSuppressedRef: true = đang ẩn gizmo (tay cầm dịch chuyển + vòng xoay + khối scale) dù có nhân
  //   vật được chọn — bật lên NGAY khi vừa CHỌN 1 động tác mới (xem setCharacterMotion, chỉ khi đổi hẳn
  //   sang clipName khác, KHÔNG bật lại khi chỉ chỉnh Tốc độ/Trim/Mirror của ĐÚNG động tác đang phát).
  // - motionPanelOpenRef: true = đang hiện bảng thông số (Tốc độ/Trim/Mirror) NỔI cạnh nhân vật trong khung
  //   3D (khác bảng cố định ở sidebar trái) — chỉ bật khi bấm LẠI vào ĐÚNG nhân vật đang được chọn mà nhân
  //   vật đó đang có động tác active (xem handlePointerDown, nhánh pickMannequinAt).
  // Cả 2 đọc/ghi qua ref (không phải state) vì cần đổi NGAY trong lúc xử lý sự kiện chuột/gọi hàm, không
  // chờ qua 1 vòng render — đúng pattern mọi trạng thái tương tác khác trong file này (ringDragRef,
  // scaleDragRef, cameraViewActiveRef...).
  const gizmoSuppressedRef = useRef(false);
  const motionPanelOpenRef = useRef(false);
  const HIP_HEIGHT_FRACTION = 0.52;
  // SỬA (phản hồi thật user: "kéo gốc của tay cầm nên ngang hông nấy đó làm tâm" — xác nhận qua
  // AskUserQuestion: muốn tay cầm dịch chuyển quay LẠI ngang hông, không còn ở mắt cá chân nữa (bản mắt cá
  // chân trước đó chỉ để tránh z-fighting với sàn, nhưng user ưu tiên tay cầm ở hông hơn) — dùng CHUNG
  // fraction với khối cầu (HIP_HEIGHT_FRACTION), tay cầm và khối cầu lại cùng ở 1 độ cao như trước.
  const HANDLE_HEIGHT_FRACTION = HIP_HEIGHT_FRACTION;
  // SỬA (phản hồi thật user: "vòng tròn xoay chỉ để gần 2 nửa đường tròn và có mũi tên xoay thôi") — tự
  // vẽ vòng cung xoay (xem buildAxisRotateHandle), KHÔNG dùng rotate-mode của TransformControls nữa —
  // ringDragRef theo dõi kéo thủ công (dx chuột -> góc xoay), giống hệt công thức kéo-xoay-tại-chỗ cũ
  // đã dùng trước khi có TransformControls (xem lịch sử handlePointerMove).
  // rotateRingRef: trục Y (quay đứng tại chỗ, màu cyan, đặt dưới CHÂN — giữ nguyên như cũ).
  // SỬA (phản hồi thật user, gửi ảnh mẫu "Edit Pose": "lấy gốc của vector di chuyển làm tâm, hãy tạo
  // vòng cung màu đỏ...nằm ngửa, vòng cung màu xanh...nằm nghiêng") — pitchRingRef (trục X, đỏ, "nằm
  // ngửa"/ngả trước-sau) và rollRingRef (trục Z, xanh dương, "nằm nghiêng"/lật trái-phải), CẢ 2 đặt
  // ngang HÔNG (trùng gốc tay cầm dịch chuyển gizmoHandleRef), khác với rotateRingRef (ở chân).
  const rotateRingRef = useRef<THREE.Group | null>(null);
  const pitchRingRef = useRef<THREE.Group | null>(null);
  const rollRingRef = useRef<THREE.Group | null>(null);
  // SỬA (phản hồi thật user: "em phải tách cho khối cầu ra 1 camera riêng biệt, khi xoay khối 3D mới
  // không ảnh hưởng tới khối cầu được" — xác nhận qua AskUserQuestion: muốn khối cầu ĐÓNG BĂNG hoàn toàn,
  // luôn hiện đúng 1 hình dạng cố định) — mount/renderer/scene/camera THỨ HAI, hoàn toàn độc lập với
  // renderer chính, chỉ để vẽ riêng 3 vòng xoay — camera này KHÔNG BAO GIỜ đổi hướng (dựng 1 lần, đứng
  // yên mãi mãi), nên khối cầu luôn hiện đúng 1 hình dạng dù camera chính xoay góc nào. Mỗi khung hình chỉ
  // cập nhật VỊ TRÍ (CSS, qua gizmoRingWrapRef) của khung canvas nhỏ này sao cho trùng đúng điểm hông nhân
  // vật đang chọn chiếu lên màn hình (tính bằng camera CHÍNH — xem effect "ring gizmo" bên dưới).
  const gizmoRingWrapRef = useRef<HTMLDivElement | null>(null);
  // SỬA (phản hồi thật user: "bấm lại nhân vật đang chuyển động thì hiện bảng thông số Tốc độ/Trim/Mirror
  // NỔI ngay cạnh nhân vật, kéo di chuyển được") — div bọc ngoài bảng nổi, vị trí (left/top) cập nhật trực
  // tiếp qua style mỗi khung hình trong loop() của effect "ring gizmo" ngay bên dưới (dùng lại đúng khối
  // chiếu toạ độ hông nhân vật lên màn hình đã có sẵn cho khối cầu xoay) — KHÔNG dùng React state để tránh
  // re-render mỗi khung hình, giống hệt pattern gizmoRingWrapRef. motionPanelDragOffsetRef giữ độ lệch
  // người dùng tự kéo bảng (pointerdown/move/up trên phần header, xem JSX) — cộng thêm vào vị trí neo tính
  // mỗi khung hình, KHÔNG reset khi nhân vật/camera di chuyển (giữ đúng chỗ khách vừa kéo tới).
  const motionPanelWrapRef = useRef<HTMLDivElement | null>(null);
  const motionPanelDragOffsetRef = useRef({ x: 0, y: 0 });
  const motionPanelDraggingRef = useRef<{ dragging: boolean; startX: number; startY: number; startOffsetX: number; startOffsetY: number }>({
    dragging: false,
    startX: 0,
    startY: 0,
    startOffsetX: 0,
    startOffsetY: 0,
  });
  const gizmoRingMountRef = useRef<HTMLDivElement | null>(null);
  const gizmoRingRendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const gizmoRingSceneRef = useRef<THREE.Scene | null>(null);
  const gizmoRingCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  // SỬA (phản hồi thật user: "làm 2 nút tạm thời Di chuyển và Xoay phía trên màn hình bên trái để tách
  // riêng 2 cái, khi nào nhấn vào nút nào thì cái đó hiện ra để thử" — thêm chế độ xem riêng TẠM THỜI để
  // test độ chính xác từng tay cầm độc lập, không chồng lẫn 2 gizmo cùng lúc như mặc định hiện tại.
  // SỬA (phản hồi thật user: "bỏ nút Di chuyển/Xoay, hiện luôn cả tay cầm dịch chuyển + vòng xoay cùng lúc,
  // hover bên nào ẩn bớt bên kia" — bỏ hẳn khái niệm mode, cả 2 bộ tay cầm LUÔN được gắn + hiện cùng lúc
  // khi chọn nhân vật, việc ẩn/hiện qua lại chuyển hẳn sang syncGizmoVisibility() (dựa theo hover).
  // SỬA LẦN 2 (phản hồi thật user, gửi ảnh mẫu 2 nút icon "Di chuyển"/"Xoay": "hiện tại mình đang kết hợp
  // xoay nhân vật và kéo nhân vật khi nhấn chuột vào, bây giờ tạo 2 nút để khi nào cần di chuyển hay xoay
  // thì nhấn vào nút đó rồi chọn nhân vật rồi thao tác" — ĐEM LẠI khái niệm mode (lý do gỡ ở trên — "kết
  // hợp" gây chồng lấn/bấm nhầm giữa tay cầm dịch chuyển và vòng xoay — không còn đúng nữa dưới áp lực
  // thực tế, khách muốn tách hẳn 2 thao tác qua 2 nút, không dựa vào hover/kéo-thật để phân biệt nữa).
  // "move" = tay cầm dịch chuyển (mũi tên XYZ), ẩn hẳn vòng xoay. "rotate" = ngược lại, chỉ vòng xoay
  // hoạt động. Mặc định "move" (hành vi quen thuộc nhất).
  type GizmoMode = "move" | "rotate";
  const gizmoModeRef = useRef<GizmoMode>("move");
  const [gizmoMode, setGizmoModeState] = useState<GizmoMode>("move");
  function setGizmoMode(mode: GizmoMode) {
    gizmoModeRef.current = mode;
    setGizmoModeState(mode);
    // Xoá sạch trạng thái hover khi đổi mode — tránh sót màu sáng/phồng vòng từ mode cũ (vd đang hover 1
    // trục rotate rồi bấm sang "move" ngay lúc đó, ring vẫn giữ màu sáng tới lần hover kế).
    updateRingHover(null);
  }
  // SỬA (phản hồi thật user: "các đường tròn của hình cầu rất khó bắt chuột, khi chuột vào đường tròn nào
  // thì đường tròn đó chuyển sang màu vàng để nhận biết, các đường tròn khác tạm thời ẩn đi cho màn hình
  // đỡ rối" — theo dõi trục đang được RÊ CHUỘT QUA (hover, khác với đang KÉO) để đổi màu + ẩn/hiện, xem
  // updateRingHover.
  const hoveredRingAxisRef = useRef<"x" | "y" | "z" | null>(null);
  // SỬA (phản hồi thật user: "khi xoay nằm ngửa và nằm nghiêng lấy gốc vector làm tâm" — bản trước xoay
  // quanh GỐC GROUP (luôn ở y=0, ngang CHÂN), khiến nhân vật "quay như cây cột cắm đất" thay vì ngả quanh
  // hông) — thêm pivotWorld: toạ độ THẾ GIỚI của điểm hông, chốt lại ngay lúc BẮT ĐẦU kéo, dùng suốt quá
  // trình kéo để tính lại group.position mỗi khung sao cho đúng điểm hông đó luôn đứng yên khi xoay (xem
  // công thức pivot ở handlePointerMove).
  // SỬA (phản hồi thật user, gửi ảnh mẫu Blender: "cho nó quay quanh tâm có bán kính r, nghĩa là di chuột
  // theo đường tròn" — bản cũ chỉ dùng dx NGANG (clientX - startX) × hệ số cố định để ra góc xoay, không
  // liên quan gì tới vị trí chuột THEO ĐƯỜNG TRÒN thật — đổi hẳn sang tính theo GÓC thật của chuột quanh
  // TÂM màn hình của khối cầu (centerX/centerY, lấy từ getBoundingClientRect() của canvas mini — same tâm
  // pickGizmoRingAt đã dùng): startAngle chốt lúc bắt đầu kéo, mỗi lần di chuột tính lại currentAngle rồi
  // CỘNG THÊM đúng phần chênh lệch góc (delta) vào góc xoay ban đầu — kéo chuột vòng quanh tâm bao nhiêu
  // độ thì nhân vật xoay đúng bấy nhiêu độ, bất kể bắt đầu kéo từ điểm nào trên vòng.
  const ringDragRef = useRef<{
    dragging: boolean;
    axis: "x" | "y" | "z";
    startRotation: number;
    pivotWorld: THREE.Vector3;
    centerX: number;
    centerY: number;
    startAngle: number;
  }>({
    dragging: false,
    axis: "y",
    startRotation: 0,
    pivotWorld: new THREE.Vector3(),
    centerX: 0,
    centerY: 0,
    startAngle: 0,
  });
  // SỬA (phản hồi thật user: "làm thêm nút gộp nhân vật... muốn gộp 2 nhân vật lại với nhau" — xác nhận qua
  // AskUserQuestion: gộp = di chuyển/xoay CÙNG NHAU như 1 khối, tách được lại sau) — snapshot vị trí/góc
  // xoay Y của CÁC NHÂN VẬT KHÁC cùng nhóm (characters[].groupId) ngay lúc BẮT ĐẦU kéo vòng xoay trục Y,
  // dùng để tính lại vị trí MỚI của từng người mỗi khung kéo (xoay quanh ĐÚNG vị trí nhân vật đang kéo –
  // pivotXZ – giữ nguyên khoảng cách tương đối, như xoay 1 khối cứng quanh tâm là người đang cầm gizmo).
  const ringDragGroupRef = useRef<{ url: string; startX: number; startZ: number; startRotY: number }[]>([]);
  // Mốc world x/z/y "lần objectChange TRƯỚC" của tay cầm dịch chuyển (TransformControls) — dùng để tính
  // delta MỖI KHUNG kéo rồi cộng dồn cho các nhân vật cùng nhóm (xem objectChange) — null giữa các lượt kéo
  // (reset ở "dragging-changed" khi bắt đầu kéo mới).
  const groupDragPrevRef = useRef<{ url: string; x: number; z: number; y: number } | null>(null);
  // Tham chiếu overlay đường bán kính nét đứt (SVG <line> + nhãn độ, hiện khi đang kéo vòng xoay) — xem
  // updateRingDragVisual, giống hệt cơ chế "Rotation: 40.74 global" của Blender trong ảnh mẫu user gửi.
  const ringDragLineRef = useRef<SVGLineElement | null>(null);
  const ringDragLineShadowRef = useRef<SVGLineElement | null>(null);
  const ringDragSvgRef = useRef<SVGSVGElement | null>(null);
  const ringDragLabelRef = useRef<HTMLDivElement | null>(null);
  // SỬA (phản hồi thật user, gửi ảnh mẫu gizmo "Edit Pose" kiểu Mixamo: "đầu mũi tên dùng để di chuyển,
  // đầu kia là hình vuông dùng để tăng kích thước nhân vật" — xác nhận qua chat: thêm 3 khối lập phương
  // nhỏ NGAY TRÊN cùng đường thẳng với 3 mũi tên dịch chuyển (tay cầm gizmoHandle), nhưng ở ĐẦU ĐỐI DIỆN
  // (hướng âm của mỗi trục world X/Y/Z — TransformControls mặc định space="world", không gọi setSpace()
  // nào khác trong file này, nên 3 mũi tên LUÔN chỉ theo đúng trục world tuyệt đối bất kể nhân vật xoay
  // hướng nào — 3 khối lập phương này phải theo ĐÚNG quy ước đó mới nằm thẳng hàng với mũi tên, không
  // xoay theo group.rotation). Kéo khối lập phương của trục nào thì co giãn ĐÚNG trục đó (không khoá tỉ
  // lệ — khác với ô Scale trên panel Transform, nơi có khoá 🔒 riêng, 2 cách chỉnh scale độc lập nhau).
  // SỬA (phản hồi thật user, gửi ảnh mẫu tay cầm dịch chuyển Blender) — nhóm gồm 3 ô vuông trên mỗi trục
  // mũi tên (kéo = co giãn/scale trục đó, xem beginScaleDrag/applyScaleDrag) + 1 vòng tròn nhỏ ở tâm
  // (thuần hiển thị).
  const moveMidHandlesRef = useRef<THREE.Group | null>(null);
  const scaleDragRef = useRef<{
    dragging: boolean;
    axis: "x" | "y" | "z";
    startX: number;
    startScale: number;
  }>({
    dragging: false,
    axis: "x",
    startX: 0,
    startScale: 1,
  });
  // SỬA (phản hồi thật user: "mũi tên này hiện ngay cùng nhân vật chỉ cần chỏ chuột vào di chuyển thôi
  // không cần qua nút xoay nữa" — trước đây phải bấm nút "Xoay" mới hiện tay cầm xoay, giờ CẢ 2 tay cầm
  // (dịch chuyển + xoay) LUÔN hiện cùng lúc ngay khi chọn nhân vật, xem selectCharacter) — bỏ hẳn khái
  // niệm "chế độ" (translate/rotate), không còn cần chuyển qua lại nữa.
  const [, forceRerender] = useState(0);
  // Đọc horizonY mới nhất trong objectChange handler (effect setup chính có deps []) mà không cần re-run
  // toàn bộ effect (tạo lại renderer/scene) mỗi khi horizonY đổi.
  const horizonYRef = useRef(horizonY);
  horizonYRef.current = horizonY;
  // Bảng hiệu chuẩn "hàng ảnh <-> độ gần/xa thật" dựng từ depth map + ground mask thật của ảnh này (xem
  // buildGroundDepthCalibration) — chính xác hơn hẳn công thức horizonY xấp xỉ, dùng khi có đủ dữ liệu.
  const [groundCalib, setGroundCalib] = useState<GroundCalibration | null>(null);
  const groundCalibRef = useRef<GroundCalibration | null>(null);
  groundCalibRef.current = groundCalib;

  useEffect(() => {
    let cancelled = false;
    if (!depthImageUrl) {
      setGroundCalib(null);
      return;
    }
    buildGroundDepthCalibration(depthImageUrl).then((calib) => {
      if (!cancelled) setGroundCalib(calib);
    });
    return () => {
      cancelled = true;
    };
  }, [depthImageUrl]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    // SỬA (phản hồi thật user: trang "3D Builder" cần xuất PNG từ đúng khung nhìn đang hiển thị) —
    // preserveDrawingBuffer: true để canvas.toDataURL() đọc được đúng khung hình vừa vẽ (mặc định
    // WebGL tự xoá buffer ngay sau mỗi khung hình để tiết kiệm bộ nhớ, toDataURL() gọi sau đó sẽ ra ảnh
    // trống/đen nếu không bật cờ này). Không ảnh hưởng hiệu năng đáng kể ở quy mô 1 khung 3D nhỏ này.
    // SỬA (phản hồi thật user, gửi ảnh chụp sàn rách lỗ chỗ như giấy xé: "ánh sáng lóa quá" — xác nhận
    // KHÔNG PHẢI ánh sáng/transparency (đã loại cả 2 ở 2 lần sửa trước) — gốc thật sự là Z-FIGHTING do
    // mất độ chính xác depth buffer khi camera nhìn gần song song 1 mặt phẳng RỘNG (sàn, mọi vertex cùng
    // Y=0) ở xa — các tam giác CÙNG mặt phẳng, cùng khoảng cách thật, nhưng sai số làm tròn depth-buffer
    // (mặc định 24-bit tuyến tính theo near/far=0.1/100) khiến tam giác này "thắng" tam giác kia ngẫu
    // nhiên theo góc nhìn, tạo lỗ rách hình tam giác y hệt ảnh gửi — càng rõ ở góc nhìn càng chúi
    // (grazing). logarithmicDepthBuffer: true đổi hẳn cách mã hoá depth sang thang LOG (chính xác hơn
    // RẤT nhiều ở khoảng xa so với near, đánh đổi 1 chút hiệu năng không đáng kể ở quy mô cảnh nhỏ này)
    // — giải pháp chuẩn của Three.js cho đúng loại lỗi z-fighting tầm xa này.
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, logarithmicDepthBuffer: true });
    renderer.setClearColor(0x000000, 0);
    // SỬA (phản hồi thật user: "vẫn nhoè" sau khi đã bật anisotropic filtering) — renderer.setPixelRatio
    // chưa từng được gọi, Three.js mặc định render ở tỉ lệ 1:1 pixel bất kể màn hình thật có mật độ điểm
    // ảnh cao hơn (Windows scale 125%/150%, màn Retina...), khiến CẢ KHUNG 3D (không riêng texture) bị
    // render ở độ phân giải thấp hơn thật rồi phóng to lên — đây mới là nguyên nhân chính của nhoè chung,
    // anisotropy chỉ xử lý được phần nhoè do góc nhìn chéo. Giới hạn ở 2 để tránh quá tải GPU trên màn
    // hình có pixel ratio rất cao.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3));
    // SỬA (phản hồi thật user: "mình muốn có bóng nhân vật trên 3D thì phải làm đèn đúng không" — "có")
    // — bật shadow map cho renderer, PCFSoftShadowMap cho viền bóng mềm tự nhiên thay vì răng cưa cứng
    // của mặc định (BasicShadowMap).
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);
    rendererRef.current = renderer;
    onCanvasReady?.(renderer.domElement);

    const scene = new THREE.Scene();
    // SỬA (phản hồi thật user: "cho sáng lên tí nữa") — tăng nhẹ cả 2 nguồn sáng.
    const ambientLight = new THREE.AmbientLight(0xffffff, 1.1);
    scene.add(ambientLight);
    // SỬA (phản hồi thật user: "khi áp dụng đèn bóng không đúng theo trong ánh sáng") — giữ lại THAM
    // CHIẾU (không chỉ add() xong bỏ qua) vào ambientLightRef/dirLightRef/extraLightsGroupRef, để effect
    // riêng applyLightSettings (xem bên dưới, phụ thuộc prop lightSettings) có thể SỬA ĐÈN CÙNG 1 OBJECT
    // này mỗi khi khách bấm "Áp dụng" ở modal "Thiết lập ánh sáng mới" — không tạo lại dirLight mới (sẽ
    // phải cấu hình lại nguyên khối shadow.camera phía dưới mỗi lần, thừa thãi).
    ambientLightRef.current = ambientLight;
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLightRef.current = dirLight;
    dirLight.position.set(1, 3, 2);
    // SỬA (cùng lý do trên, "có") — bật đổ bóng cho đèn hướng này (nguồn sáng duy nhất có hướng rõ ràng,
    // AmbientLight không có hướng nên không đổ bóng được). Khung nhìn chiếu bóng (shadow.camera) phải đủ
    // RỘNG để phủ hết khu vực nhân vật di chuyển trên sàn (bán kính ~6, xem CircleGeometry(6,...) của
    // ground ở dưới) — hẹp quá sẽ cắt cụt bóng ở nhân vật đứng xa tâm.
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.camera.left = -8;
    dirLight.shadow.camera.right = 8;
    dirLight.shadow.camera.top = 8;
    dirLight.shadow.camera.bottom = -8;
    dirLight.shadow.camera.near = 0.1;
    dirLight.shadow.camera.far = 20;
    dirLight.shadow.bias = -0.0015;
    scene.add(dirLight);
    // SỬA (cùng lý do trên) — nhóm chứa đèn PHỤ (đèn thứ 2/3/4 nếu khách bấm "+ Thêm ánh sáng" trong
    // modal) — các đèn phụ này KHÔNG castShadow (tránh cộng dồn nhiều shadow camera tốn hiệu năng, và vì
    // UI "spread"/độ mềm bóng chỉ áp dụng cho 1 đèn chính), chỉ góp thêm sáng/màu.
    const extraLightsGroup = new THREE.Group();
    scene.add(extraLightsGroup);
    extraLightsGroupRef.current = extraLightsGroup;

    // Mặt đất mờ — chỉ để mắt có điểm neo chiều sâu khi xoay, không phải khối 3D thật dựng từ Fal.
    // SỬA (phản hồi thật user: "sao có chỗ sáng chỗ tối" — mesh này (hình tròn xám lớn bao quanh lưới,
    // thấy rõ trong mọi ảnh chụp) trước dùng MeshStandardMaterial (CÓ tính ánh sáng) — bị đèn
    // ambient/directional chiếu lệch tạo mảng sáng/tối rõ rệt, dù sàn/lưới chính đã đổi sang unlit từ
    // trước. Đổi nốt sang MeshBasicMaterial (không tính ánh sáng) cho nhất quán — giờ KHÔNG còn vật thể
    // nào trong nhóm sàn/nền chịu ảnh hưởng ánh sáng nữa.
    // SỬA (phản hồi thật user, "vẫn còn"/"vẫn bị" lặp lại nhiều lần sau 2 lần sửa Z-fighting BÊN TRONG
    // sàn chính — hoá ra KHÔNG PHẢI lỗi đó: đây là 1 mesh RIÊNG (hình tròn bán kính 6, RỘNG HƠN hẳn sàn
    // chính chỉ ~5 đơn vị) nằm CÙNG mặt phẳng Y=0 với sàn chính — 2 vật thể KHÁC NHAU chồng khít lên nhau
    // tại vùng chúng giao nhau -> Z-fighting GIỮA 2 OBJECT (không phải nội bộ 1 mesh, nên 2 lần sửa trước
    // không đụng tới được). Hạ thấp xuống dưới sàn chính (y=-0.02, dưới hẳn gridLines y=0.006 lẫn sàn
    // chính y=0) — chỉ là vòng neo thị giác mờ, lệch Y chút xíu không ảnh hưởng gì, hết hẳn z-fighting.
    const ground = new THREE.Mesh(new THREE.CircleGeometry(6, 32), new THREE.MeshBasicMaterial({ color: 0x1f2937, transparent: true, opacity: 0.35 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    scene.add(ground);

    const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 100);
    cameraRef.current = camera;
    sceneRef.current = scene;

    // Vật thể camera (icon thân máy + khung dây hình chóp thể hiện trường nhìn, kiểu Blender) — build MỚI
    // mỗi lần setCameraView() được gọi (xem buildCameraObjectGroup bên dưới, hàm này KHÔNG còn dựng 1 vật
    // cố định ở đây nữa — "hiển thị tất cả camera đã chọn" nghĩa là mỗi preset bấm thêm phải giữ lại vật
    // cũ, không đè lên nhau).

    // Camera RIÊNG dùng để render ảnh xem trước (panel phải) — không thêm vào scene graph (camera không
    // cần nằm trong scene graph để dùng với renderer.render), chỉ cần updateMatrixWorld đúng mỗi khi
    // setCameraView() đặt vị trí/hướng mới.
    previewCameraRef.current = new THREE.PerspectiveCamera(46, 16 / 9, 0.1, 100);

    // SỬA (phản hồi thật user: "em vẽ chưa đạt", khối 3D hiện ra như 1 lát mỏng/dẹt thay vì địa hình)
    // — camera cũ gần như NGANG TẦM với lưới địa hình (chỉ cao 3.4, nhìn thẳng dọc trục Z, đúng trục
    // chiều sâu của lưới) nên toàn bộ chiều sâu Z (5 đơn vị) bị "ép dẹt" về gần như 1 điểm trên màn
    // hình theo hướng nhìn — chỉ còn thấy bề rộng X và chiều cao Y mỏng, giống đúng hình lát dẹt user
    // chụp. Nâng camera cao hẳn lên (góc nhìn chéo từ trên xuống, kiểu bản đồ nổi) + ngắm vào giữa lưới
    // địa hình (Z=-2.5, không phải mép gần Z=0) để chiều sâu hiện rõ thành khoảng cách trên màn hình
    // thay vì chồng lên hướng nhìn. KHÔNG đổi azimuth (vẫn 0, cố định) — giữ đúng tương ứng trái/phải
    // giữa ảnh 2D và khung 3D cho vị trí nhân vật.
    // SỬA (biên độ cao tăng 2.2 -> 3.6, đỉnh cao hơn trước) — nâng camera + điểm ngắm lên chút để đỉnh
    // cao nhất không bị khung hình cắt mất, vẫn giữ nguyên azimuth=0 (tương ứng trái/phải với ảnh 2D).
    // SỬA (phản hồi thật user: "cho full khung 3d" — sau khi phóng to khung hiển thị, khối địa hình
    // trông nhỏ lọt thỏm giữa nhiều khoảng tối trống xung quanh) — đo thử bằng script riêng (đếm % pixel
    // thật sự có vẽ khối trong khung, xem file test đã dùng) để tìm đúng thông số thay vì đoán mò: kéo
    // camera gần hơn KHÔNG ĐỦ (chỉ zoom, khoảng trống phía TRÊN khối vẫn y nguyên tỷ lệ vì góc nhìn
    // không đổi) — phải NGHIÊNG CAMERA XUỐNG SÂU HƠN (hạ bớt khoảng cách ngang theo Z so với độ cao,
    // nhìn gần như từ trên xuống hơn) để giảm hẳn khoảng trời trống phía trên khối, đo được tăng từ
    // ~27% lấp đầy khung lên ~43%. KHÔNG đổi azimuth (vẫn 0, tương ứng trái/phải với ảnh 2D).
    function updateCamera() {
      // SỬA (phản hồi thật user, 2 ảnh mẫu "Enter camera view") — đang "đứng trong" 1 camera cụ thể thì
      // camera xem trước CHÍNH = THẲNG vị trí/hướng của camera đó (đọc qua matrixWorld, luôn đúng real-
      // time kể cả camera đó đang bị kéo/xoay bởi gizmo hay animation Camera moves) — bỏ qua HẲN công thức
      // orbit bên dưới trong lúc này. Về lại orbit tự do khi exitCameraView() đặt ref này về null.
      const viewingCam = cameraViewActiveRef.current;
      if (viewingCam) {
        // SỬA (lỗi thật phát hiện qua ảnh user chụp: "Camera preview" trống trơn khi chọn camera — cùng
        // gốc lỗi áp dụng ở đây) — trước đây đọc qua matrixWorld (gồm CẢ scale 0.35 mới thêm lúc thu nhỏ
        // mô hình camera) rồi suy ra quaternion bằng setFromRotationMatrix — hàm này giả định ma trận
        // KHÔNG có scale (chỉ xoay thuần), ma trận có scale cho ra quaternion SAI/không chuẩn hoá, hướng
        // nhìn bị méo. Vật thể camera luôn là con TRỰC TIẾP của scene (không lồng qua group cha nào có
        // transform riêng), nên position/quaternion CỤC BỘ của nó CHÍNH LÀ world position/quaternion —
        // chép thẳng, không qua matrix, vừa đúng vừa không phụ thuộc scale gì cả.
        // SỬA (phản hồi thật user, gửi ảnh mẫu nút "Control camera") — nếu đang bật chế độ điều khiển trực
        // tiếp, TÍNH LẠI vị trí/hướng THẬT của camera (viewingCam, cũng chính là vật thể camera trong cảnh)
        // theo quỹ đạo orbit riêng (controlledOrbitRef, cập nhật bởi handlePointerMove/handleWheel) TRƯỚC
        // khi chép sang camera xem trước — nghĩa là kéo/lăn chuột giờ di chuyển ĐÚNG camera thật, không chỉ
        // mỗi khung nhìn tạm thời. Dùng lại computeOrbitUpVector để tránh gimbal lock y hệt orbit tự do.
        // SỬA (phản hồi thật user: "zoom to nhỏ được" lúc đang xem camera — lăn chuột giờ zoom được NGAY
        // dù chưa bật "Control camera", xem handleWheel) — bỏ điều kiện cameraViewControlRef ở đây, chỉ
        // cần controlledOrbitRef CÓ GIÁ TRỊ (đặt bởi setControlCameraActive HOẶC lần lăn chuột đầu tiên)
        // là áp dụng lại vị trí/hướng — giữ nguyên kéo-chuột-xoay vẫn cần bật Control camera (xem
        // handlePointerDown, không đổi gì ở đây).
        if (controlledOrbitRef.current) {
          const { target, az: cAz, pitch: cPitch } = controlledOrbitRef.current;
          // SỬA (phòng ngừa: user báo 2 lần khung 3D CHÍNH bị đen hoàn toàn, không tái hiện được qua test
          // thủ công — nghi ngờ do dist/azimuth/pitch rơi vào giá trị suy biến khiến camera.lookAt() cho ra
          // ma trận NaN, làm renderer.render() không vẽ được gì) — kẹp sàn dist tối thiểu ngay tại điểm ÁP
          // DỤNG (không chỉ ở handleWheel) để dù ref có lỡ mang giá trị quá nhỏ/0 từ đâu đó cũng không bao
          // giờ tạo ra camera trùng vị trí với điểm nhắm (nguyên nhân kinh điển gây ma trận suy biến).
          const cDist = Math.max(0.1, controlledOrbitRef.current.dist);
          viewingCam.position.set(
            target.x + Math.sin(cAz) * Math.cos(cPitch) * cDist,
            target.y + Math.sin(cPitch) * cDist,
            target.z + Math.cos(cAz) * Math.cos(cPitch) * cDist
          );
          computeOrbitUpVector(cAz, cPitch, 0, viewingCam.up);
          viewingCam.lookAt(target);
          viewingCam.rotateY(Math.PI);
          reportCameraTransform(viewingCam);
        }
        camera.position.copy(viewingCam.position);
        camera.quaternion.copy(viewingCam.quaternion);
        return;
      }
      // SỬA (phản hồi thật user: "muốn xoay 3d chỉ cần giữ chuột phải và trái là xoay" — trước đây phải
      // bấm bật "Xem chi tiết" hoặc "Di chuyển" mới xoay được, mặc định camera CỐ ĐỊNH) — bỏ hẳn nhánh
      // camera cố định cũ, LUÔN dùng công thức orbit quanh INSPECT_TARGET theo azimuth/pitch/distance (xem
      // handlePointerDown/handlePointerMove — giờ kéo chuột ở vùng trống BẤT KỲ lúc nào cũng xoay, không
      // cần bật chế độ nào nữa). INSPECT_DEFAULTS đã được đo khớp đúng góc nhìn cố định cũ (xem khai báo),
      // nên lần hiện đầu tiên KHÔNG đổi gì so với trước, chỉ khác là giờ kéo được.
      const az = Number.isFinite(inspectAzimuthRef.current) ? inspectAzimuthRef.current : INSPECT_DEFAULTS.azimuth;
      const pitch = Number.isFinite(inspectPitchRef.current) ? inspectPitchRef.current : INSPECT_DEFAULTS.pitch;
      // SỬA (phòng ngừa: user báo 2 lần khung 3D CHÍNH bị đen hoàn toàn, tay cầm/ring overlay vẫn còn —
      // dấu hiệu ĐIỂN HÌNH của camera.lookAt() ra ma trận NaN khi camera trùng vị trí điểm nhắm, dù chưa
      // tìm ra CHÍNH XÁC đường nào khiến inspectDistanceRef rơi về 0 — kẹp sàn ngay tại điểm DÙNG, không
      // chỉ ở handleWheel, để không bao giờ xảy ra dù ref có lỡ mang giá trị xấu từ đâu) — Number.isFinite
      // phòng luôn trường hợp NaN lọt vào (Math.max(0.1, NaN) vẫn ra NaN, phải lọc riêng).
      const dist = Number.isFinite(inspectDistanceRef.current) ? Math.max(0.1, inspectDistanceRef.current) : INSPECT_DEFAULTS.distance;
      camera.position.set(
        inspectTargetRef.current.x + Math.sin(az) * Math.cos(pitch) * dist,
        inspectTargetRef.current.y + Math.sin(pitch) * dist,
        inspectTargetRef.current.z + Math.cos(az) * Math.cos(pitch) * dist
      );
      // SỬA (phản hồi thật user, gửi ảnh mẫu thêm preset "Dutch angle" — góc nghiêng camera đặc trưng
      // kiểu phim) — "nghiêng" nghĩa là XOAY QUANH CHÍNH TRỤC NGẮM (trục nối camera->điểm nhìn), KHÔNG
      // phải đổi azimuth/pitch (2 trục đó chỉ đổi VỊ TRÍ/HƯỚNG nhìn, không tạo được hiệu ứng nghiêng ngang
      // đường chân trời đặc trưng của Dutch angle). Làm bằng cách xoay vector "up" (mặc định true-vertical
      // 0,1,0) quanh ĐÚNG trục ngắm thật (hướng camera->điểm nhìn, không phải trục Z màn hình cố định —
      // nếu dùng trục cố định thì chỉ đúng khi azimuth=0, lệch hẳn ở góc azimuth khác) 1 góc roll, TRƯỚC
      // KHI gọi lookAt (three.js dùng up để tính trục X/Y cục bộ của camera trong lookAt, roll ảnh hưởng
      // ngay). roll=0 (mọi preset khác) thì up vẫn y hệt (0,1,0) như trước, không đổi gì.
      // SỬA (lỗi thật: "top view sai hướng" — xem computeOrbitUpVector) — thay vì chỉ xoay (0,1,0) theo
      // roll như trước (vẫn bị gimbal lock ở pitch gần 90°), dùng CÔNG THỨC ỔN ĐỊNH tính thẳng up đúng
      // theo az/pitch rồi mới áp roll lên trên — đúng ở MỌI pitch, không riêng lúc có roll.
      const roll = Number.isFinite(inspectRollRef.current) ? inspectRollRef.current : 0;
      computeOrbitUpVector(az, pitch, roll, camera.up);
      camera.lookAt(inspectTargetRef.current.x, inspectTargetRef.current.y, inspectTargetRef.current.z);
    }
    updateCamera();

    const resize = () => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    // Gizmo mũi tên XYZ kéo nhân vật, gắn ngay khi bấm trúng (xem handlePointerDown). SỬA (phản hồi thật
    // user: "không có chiều lên xuống à" — xác nhận muốn thêm trục Y để nhấc nhân vật khỏi mặt sàn, vd
    // đứng lên bậc thang) — showY=true, cho kéo cả lên/xuống (xem elevationY ở PositionedCharacter).
    // Thêm getHelper() vào scene (bản three.js mới, API tách riêng phần hiển thị khỏi logic điều khiển),
    // chưa gắn vào object nào (object=undefined) cho tới khi khách bấm trúng 1 nhân vật.
    const transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setMode("translate");
    transformControls.showY = true;
    // SỬA (phản hồi thật user: "mũi tên của tay cầm ngắn và đang nằm trong khối cầu" — xác nhận qua
    // AskUserQuestion: muốn mũi tên dài hơn, thò ra ngoài khối cầu — tăng size 0.8 -> 1.5 để đầu mũi tên
    // vượt ra ngoài bán kính khối cầu (0.5), dễ nhìn thấy và dễ bấm trúng hơn.
    // SỬA LẦN 2 (phản hồi thật user, gửi ảnh mẫu: "tay di chuyển đang đậm cho mỏng lại" — TransformControls
    // không có thuộc tính riêng chỉnh ĐỘ DÀY mũi tên độc lập với CHIỀU DÀI (geometry mũi tên/trục built-in
    // của three.js, tỉ lệ dày/dài cố định bên trong, chỉ "size" là đòn bẩy công khai duy nhất, scale ĐỀU cả
    // 2 chiều) — giảm 1.5 -> 1.15, mỏng/nhỏ lại rõ rệt nhưng đầu mũi tên vẫn thò ra ngoài vòng xoay (giờ đã
    // mỏng + nhỏ hơn nhiều so với lúc chốt 1.5), không lùi hẳn về bên trong như bản gốc 0.8.
    transformControls.size = 1.15;
    scene.add(transformControls.getHelper());
    transformControlsRef.current = transformControls;

    // SỬA (phản hồi thật user, gửi video mẫu topview.ai: "click an anchor, then drag the gizmo to move
    // it" — tay cầm XYZ CHUẨN riêng cho việc chỉnh sửa 1 điểm path, KHÔNG dùng chung transformControls ở
    // trên (đang gắn vào gizmoHandle của nhân vật, dùng chung sẽ xung đột object đang attach lúc cả 2 thứ
    // cùng tồn tại) — giữ NGUYÊN mặc định của three.js (cả 2 hướng +/- mỗi trục, có cả 3 ô vuông mặt
    // phẳng XY/YZ/XZ), không áp bất kỳ tuỳ biến nào như transformControls ở trên (khớp đúng hình dạng gốc
    // thấy trong video mẫu, không phải kiểu đã chỉnh riêng cho nhân vật).
    const pathPointControls = new TransformControls(camera, renderer.domElement);
    pathPointControls.setMode("translate");
    // SỬA (phản hồi thật user: "giảm độ bắt chuột của tay kéo trong path xuống" — three.js không tách
    // riêng vùng bắt chuột khỏi kích thước hiển thị cho TransformControls (giữ nguyên mặc định, không tuỳ
    // biến picker riêng như transformControls của nhân vật ở trên) — "size" là đòn bẩy DUY NHẤT, giảm
    // luôn cả vùng bắt lẫn kích thước nhìn thấy cùng lúc. Giảm 0.6 -> 0.45.
    // SỬA (phản hồi thật user: "giảm xuống tiếp" — giảm tiếp 0.45 -> 0.35.
    // SỬA (phản hồi thật user: "tay kéo chỉnh sửa dài thêm 1 tý" — tăng lại 0.35 -> 0.45.
    pathPointControls.size = 0.45;
    pathPointControls.enabled = false;
    scene.add(pathPointControls.getHelper());
    pathPointControlsRef.current = pathPointControls;
    const pathPointDummy = new THREE.Object3D();
    scene.add(pathPointDummy);
    pathPointDummyRef.current = pathPointDummy;
    // Mỗi lần kéo tay cầm này đổi vị trí dummy -> ghi ngược lại ĐÚNG điểm đang chỉnh trong pathPointsRef
    // + dựng lại hình vẽ path (chấm + đường + mũi tên) để thấy thay đổi NGAY trong lúc kéo.
    pathPointControls.addEventListener("objectChange", () => {
      const idx = pathEditingIndexRef.current;
      const id = activePathIdRef.current;
      const path = id ? pathsRef.current.get(id) : undefined;
      if (idx === null || !path) return;
      // SỬA (phản hồi thật user: "path được tự do kéo ra ngoài lưới" — bỏ lại khoá X/Z theo thảm (từng
      // thêm vì "ra khỏi lưới kéo rất khó", nhưng user xác nhận MUỐN path tự do ra ngoài lưới).
      // SỬA (phản hồi thật user: "bỏ khống chế chiều cao đi" — bỏ nốt khoá Y từng giữ lại ở đây (tránh
      // banner che khuất) — tay kéo chỉnh từng điểm giờ tự do kéo cao/thấp không giới hạn.
      // SỬA (phản hồi thật user: "khi kéo path nhân vật có di chuyển nhưng... nhân vật không đúng vị trí
      // trên path" rồi "nhân vật vẫn không di chuyển theo path" — té ra đây là 1 gizmo KHÁC HẲN với tay
      // cầm "di chuyển cả khối" (pathMoveControls) đã vá trước đó: đây là tay cầm chỉnh RIÊNG 1 điểm
      // (bấm trúng 1 chấm tròn trên path đã lưu để vào submode "Editing path"). Nếu khách kéo ĐÚNG điểm
      // đầu (idx===0) — nơi nhân vật/camera đứng theo quy ước setPathTarget — handler này trước giờ CHƯA
      // TỪNG đụng tới nhân vật, nên path đổi hình nhưng nhân vật đứng y nguyên chỗ cũ. Cộng THÊM đúng
      // delta của điểm 0 vào group thật, y hệt cách đã làm ở pathMoveControls.
      const oldPoint0 = idx === 0 && path.targetUrl ? path.points[0]?.clone() : null;
      path.points[idx] = pathPointDummy.position.clone();
      rebuildPathVisual(id!);
      updatePathPointHover(idx);
      // SỬA (phản hồi thật user, gửi ảnh Thanh niên_2 lệch khỏi path dù đã vá: objectChange bắn RẤT NHIỀU
      // lần liên tục trong 1 lượt kéo chuột THẬT (khác 1 cú "kéo" duy nhất lúc test tự động) — gọi thẳng
      // onCharacterWorldXZ/onCharacterMove (setState ở cha) ở đây kích hoạt effect NẶNG "Dựng lại
      // mannequin" lặp lại liên tục trong lúc đang kéo, dễ race. Chỉ dời group thật (rẻ) ở đây, dời việc
      // báo lên state cha xuống đúng 1 lần lúc buông chuột (xem "dragging-changed" bên dưới) — cùng pattern
      // "commit on release" áp dụng cho pathMoveControls.
      if (oldPoint0 && path.targetUrl) {
        const delta = path.points[0].clone().sub(oldPoint0);
        if (delta.lengthSq() > 0) {
          const targetGroup = findCharacterGroupByUrl(path.targetUrl) ?? findCameraGroup(path.targetUrl);
          if (targetGroup) {
            targetGroup.position.add(delta);
            if (attachedGroupRef.current === targetGroup) attachTranslateHandle(targetGroup);
          }
        }
      }
    });
    // SỬA (giống hệt lý do ở TransformControls của nhân vật: kéo tay cầm KHÔNG được để camera chính cũng
    // orbit theo cùng lúc) — tắt orbit tạm trong lúc đang kéo tay cầm này.
    pathPointControls.addEventListener("dragging-changed", (event) => {
      orbitDragRef.current.dragging = false;
      panDragRef.current.dragging = false;
      if (!(event as unknown as { value: boolean }).value) {
        // SỬA (phản hồi thật user — xem ghi chú đầy đủ ở objectChange phía trên) — buông chuột xong mới
        // báo NGƯỢC vị trí cuối cùng của nhân vật/camera (nếu điểm 0 vừa đổi) lên state cha, đúng 1 lần.
        const idx = pathEditingIndexRef.current;
        const id = activePathIdRef.current;
        const path = id ? pathsRef.current.get(id) : undefined;
        if (idx === 0 && path?.targetUrl) {
          const targetGroup = findCharacterGroupByUrl(path.targetUrl) ?? findCameraGroup(path.targetUrl);
          if (targetGroup) {
            reportTransform(targetGroup, path.targetUrl);
            onCharacterElevate?.(path.targetUrl, targetGroup.position.y);
            onCharacterWorldXZ?.(path.targetUrl, targetGroup.position.x, targetGroup.position.z);
            if (onCharacterMove) {
              const nx = Math.min(1, Math.max(0, targetGroup.position.x / 5 + 0.5));
              const depth = Math.min(5, Math.max(0, -targetGroup.position.z));
              const ny = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
              onCharacterMove(path.targetUrl, { x: nx, y: ny });
            }
          }
        }
        return;
      }
    });

    // SỬA (phản hồi thật user: "nhấp vào bất cứ điểm nào trên đường vừa vẽ nó cũng sáng lên và tay cầm di
    // chuyển cũng hiện lên, lúc này ta có thể di chuyển — còn muốn chỉnh sửa từng điểm phải bấm nút Editing
    // path") — tay cầm XYZ RIÊNG, tách biệt hẳn pathPointControls ở trên, dùng để kéo DI CHUYỂN CẢ PATH
    // (mọi điểm cùng lúc, giữ nguyên hình dạng) khi path đã được chọn (xem selectWholePath) — khác với
    // pathPointControls chỉ chỉnh 1 điểm riêng lẻ lúc ở trong "Editing path" submode.
    const pathMoveControls = new TransformControls(camera, renderer.domElement);
    pathMoveControls.setMode("translate");
    // SỬA (phản hồi thật user: "mình chỉ lấy 1 tay kéo cho nhân vật làm tay kéo chung thôi em" — đổi
    // 0.9 -> 1.15, khớp ĐÚNG size của tay cầm nhân vật (transformControls ở trên) + gọi chung
    // applyGizmoArrowStyle — tay cầm di chuyển path giờ trông giống hệt tay cầm nhân vật, không còn 2
    // kiểu khác nhau.
    pathMoveControls.size = 1.15;
    pathMoveControls.enabled = false;
    scene.add(pathMoveControls.getHelper());
    pathMoveControlsRef.current = pathMoveControls;
    applyGizmoArrowStyle(pathMoveControls);
    const pathMoveDummy = new THREE.Object3D();
    scene.add(pathMoveDummy);
    pathMoveDummyRef.current = pathMoveDummy;
    // Mỗi lần kéo tay cầm này đổi vị trí dummy -> tính ĐỘ LỆCH (delta) so với lần trước, cộng dồn ĐÚNG độ
    // lệch đó vào MỌI điểm trong pathPointsRef (không gán lại vị trí tuyệt đối như pathPointControls, vì
    // đây là di chuyển CẢ khối, không phải 1 điểm) rồi dựng lại hình vẽ.
    // SỬA (phản hồi thật user: "path được tự do kéo ra ngoài lưới" — bỏ lại khoá X/Z theo thảm từng thêm
    // vì "ra khỏi lưới kéo rất khó" — user xác nhận MUỐN path tự do ra ngoài lưới, không khoá cứng nữa.
    // SỬA (phản hồi thật user: "bỏ khống chế chiều cao đi" — bỏ nốt khoá Y (từng giữ lại để tránh banner
    // che khuất) — tay kéo di chuyển cả path giờ cũng tự do kéo cao/thấp không giới hạn, đồng bộ với tay
    // kéo chỉnh từng điểm đã bỏ khoá này trước đó.
    pathMoveControls.addEventListener("objectChange", () => {
      const id = selectedPathIdRef.current;
      const path = id ? pathsRef.current.get(id) : undefined;
      if (!path) return;
      const delta = pathMoveDummy.position.clone().sub(pathMoveLastPosRef.current);
      if (delta.lengthSq() > 0) {
        path.points = path.points.map((p) => p.clone().add(delta));
        pathMoveLastPosRef.current.copy(pathMoveDummy.position);
        rebuildPathVisual(id!);
        // SỬA (phản hồi thật user: "bên path cũng có chức năng kéo to nhỏ") — 3 ô vuông mid-shaft bám
        // theo NGAY mỗi lần kéo tay cầm di chuyển (gọi trực tiếp ở đây, không phụ thuộc vòng lặp render
        // mỗi khung hình — tin cậy hơn với môi trường dev/HMR).
        updatePathMoveMidHandlesFollow();
        reportPathTransform(id!);
        // SỬA (phản hồi thật user, gửi video quay màn hình: "khi đã gắn nhân vật lên path thì ta di
        // chuyển path thì nhân vật tự di chuyển theo path") — trước đây kéo CẢ KHỐI path chỉ đổi
        // path.points (hình vẽ), KHÔNG đụng tới nhân vật/camera đã gán làm đích (targetUrl) — nhân vật bị
        // "bỏ lại" đứng yên trong khi path trôi đi chỗ khác. Giờ nếu path này đang có targetUrl, cộng
        // THÊM đúng delta vừa kéo vào group thật của nhân vật/camera đó — cùng 1 độ dịch chuyển world với
        // path, giữ nguyên vị trí TƯƠNG ĐỐI trên path (y hệt cách nhóm nhân vật cùng groupId di chuyển
        // cùng nhau ở applyRingDrag, xem groupDragPrevRef) — rồi báo lại transform/vị trí 2D lên state cha
        // như mọi thao tác kéo khác, để không bị "giật" về chỗ cũ lúc dựng lại mannequin lần sau.
        // SỬA (phản hồi thật user, gửi ảnh Thanh niên_2 lệch hẳn khỏi path dù đã vá objectChange: "khi
        // path đã đứng yên rồi thì nhân vật phải nhảy đến vị trí chấm xanh... hiện tại nhân vật chưa di
        // chuyển đến điểm xanh") — objectChange bắn RẤT NHIỀU lần liên tục trong 1 lượt kéo chuột thật
        // (khác hẳn 1 cú "kéo" duy nhất lúc test tự động) — gọi onCharacterWorldXZ/onCharacterMove (tức
        // setState ở component cha) ngay TRONG objectChange nghĩa là effect NẶNG "Dựng lại mannequin" (xoá
        // + dựng lại toàn bộ model/IK/material) bị kích hoạt lặp lại RẤT NHIỀU lần trong lúc đang kéo —
        // dễ xảy ra race giữa nhiều lượt dựng lại chồng chéo, lượt rebuild cuối có thể đọc nhầm state cũ.
        // Chỉ di chuyển THẬT group trong Three.js ở đây (rẻ, không kích hoạt rebuild) — dời việc báo lên
        // state cha (nặng, kích hoạt rebuild) xuống đúng 1 LẦN DUY NHẤT lúc buông chuột (xem
        // "dragging-changed" bên dưới), y hệt pattern "commit on release" áp dụng cho các gizmo kéo nặng
        // khác trong file này.
        if (path.targetUrl) {
          const targetGroup = findCharacterGroupByUrl(path.targetUrl) ?? findCameraGroup(path.targetUrl);
          if (targetGroup) {
            targetGroup.position.add(delta);
            if (attachedGroupRef.current === targetGroup) attachTranslateHandle(targetGroup);
          }
        }
      }
    });
    pathMoveControls.addEventListener("dragging-changed", (event) => {
      orbitDragRef.current.dragging = false;
      panDragRef.current.dragging = false;
      if (!(event as unknown as { value: boolean }).value) {
        // SỬA (phản hồi thật user — xem ghi chú đầy đủ ở objectChange phía trên) — buông chuột xong mới
        // báo NGƯỢC vị trí cuối cùng của nhân vật/camera đang gán làm đích lên state cha (đúng 1 lần),
        // tránh kích hoạt effect "Dựng lại mannequin" liên tục trong lúc đang kéo.
        const id = selectedPathIdRef.current;
        const path = id ? pathsRef.current.get(id) : undefined;
        if (path?.targetUrl) {
          const targetGroup = findCharacterGroupByUrl(path.targetUrl) ?? findCameraGroup(path.targetUrl);
          if (targetGroup) {
            reportTransform(targetGroup, path.targetUrl);
            onCharacterElevate?.(path.targetUrl, targetGroup.position.y);
            onCharacterWorldXZ?.(path.targetUrl, targetGroup.position.x, targetGroup.position.z);
            if (onCharacterMove) {
              const nx = Math.min(1, Math.max(0, targetGroup.position.x / 5 + 0.5));
              const depth = Math.min(5, Math.max(0, -targetGroup.position.z));
              const ny = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
              onCharacterMove(path.targetUrl, { x: nx, y: ny });
            }
          }
        }
        return;
      }
    });
    // SỬA (phản hồi thật user: "bên path cũng có chức năng kéo to nhỏ" — 3 ô vuông mid-shaft giống HỆT
    // nhân vật (dùng lại buildMoveMidHandles()), bám theo pathMoveDummy thay vì gizmoHandleRef (xem
    // updatePathMoveMidHandlesFollow trong loop()) — kéo 1 ô co/giãn CẢ path quanh tâm theo đúng trục đó
    // (xem beginPathScaleDrag/applyPathScaleDrag).
    const pathMoveMidHandles = buildMoveMidHandles();
    pathMoveMidHandles.visible = false;
    scene.add(pathMoveMidHandles);
    pathMoveMidHandlesRef.current = pathMoveMidHandles;

    // SỬA (phản hồi thật user: "không chỉnh được cử động tay" — lỗi THẬT phát hiện lúc test: cách cũ dùng
    // TransformControls (xem lịch sử sửa) bắt khách phải bấm TRÚNG quả cầu cam TRƯỚC rồi lại phải bấm-kéo
    // TIẾP 1 trong 3 mũi tên nhỏ xíu mới xuất hiện — xác nhận qua debug: bấm trúng quả cầu có attach đúng,
    // nhưng không 1 cú kéo nào set được `axis` vì mũi tên quá nhỏ ở khoảng cách camera thường dùng, kéo
    // ngay tại quả cầu không có tác dụng gì. Bỏ hẳn TransformControls cho tính năng này — tự làm "kéo tự
    // do" (free-drag) kiểu thường thấy ở các tool 3D đơn giản: bấm trúng quả cầu là kéo được NGAY, theo
    // 1 mặt phẳng tưởng tượng LUÔN quay mặt về camera đi qua đúng vị trí quả cầu lúc bắt đầu kéo (xem
    // beginIKHandDrag/applyIKHandDrag) — không cần bấm trúng thêm bất kỳ mũi tên nào nữa.

    // SỬA (phản hồi thật user: "mũi tên di chuyển hiện tại có 2 đầu, bỏ 1 đầu bên hình hộp đi — mũi tên
    // chỉ có nhiệm vụ di chuyển, hình hộp chỉ có nhiệm vụ co giãn kích thước" — TransformControls MẶC ĐỊNH
    // vẽ 2 mũi tên MỖI trục (1 ở +0.5, 1 ở -0.5, xem gizmoTranslate trong TransformControls.js của
    // three.js) + 2 vùng bắt chuột ẩn tương ứng (pickerTranslate, cũng tại +0.3/-0.3) — ĐẦU ÂM (-0.5) vốn
    // nằm ĐÚNG chỗ 3 khối lập phương scale mới thêm (đặt cách tâm 1.35 theo hướng ÂM mỗi trục, xem
    // SCALE_HANDLE_DIST), nên trước đây bấm vào khối scale có lúc vẫn vô tình trúng luôn picker ẩn của
    // TransformControls phía dưới, kích hoạt nhầm di chuyển. Ẩn HẲN cả phần HIỂN THỊ (gizmo) lẫn phần BẮT
    // CHUỘT (picker) của đúng 2 mesh hướng ÂM — giữ nguyên hướng DƯƠNG (mũi tên thật, dùng để di chuyển).
    // TransformControls lưu các mesh này trong object con "_gizmo" (TransformControlsGizmo, không có
    // field chính thức trong type khai báo .d.ts nhưng CÓ THẬT lúc chạy — xem setupGizmo() trong
    // TransformControls.js: mỗi mesh clone được gắn .name = "X"/"Y"/"Z" VÀ giữ nguyên .position đã đặt
    // trong gizmoTranslate/pickerTranslate, nên lọc theo đúng "tên trục + toạ độ âm trên chính trục đó" là
    // xác định được CHÍNH XÁC đúng 2 mesh cần ẩn, không đụng gì tới mesh hướng dương).
    // SỬA (phát hiện thật khi code: .visible=false KHÔNG đủ — updateMatrixWorld() của TransformControls
    // (three.js) tự đặt LẠI handle.visible = true cho MỌI handle thuộc mode hiện tại ở ĐẦU MỖI LẦN gọi
    // (chạy lại mỗi khung hình), ghi đè ngay bất kỳ .visible=false nào set 1 lần lúc khởi tạo — phải XOÁ
    // HẲN (remove) 2 mesh hướng âm khỏi children của gizmo.translate/picker.translate, không chỉ ẩn.
    // SỬA (phản hồi thật user: "mình chỉ lấy 1 tay kéo cho nhân vật làm tay kéo chung thôi em" — tách
    // thành hàm DÙNG CHUNG (applyGizmoArrowStyle, khai báo cùng buildMoveMidHandles bên dưới) thay vì
    // chỉ áp dụng riêng cho transformControls của nhân vật — gọi lại y hệt cho pathMoveControls để tay
    // cầm di chuyển CẢ path có ĐÚNG 1 kiểu hình dạng/kích thước với tay cầm nhân vật, không còn 2 kiểu
    // tay kéo khác nhau trong cùng 1 app.
    applyGizmoArrowStyle(transformControls);

    // "Handle" rỗng làm điểm neo cho gizmo — xem ghi chú ở khai báo gizmoHandleRef phía trên.
    const gizmoHandle = new THREE.Object3D();
    scene.add(gizmoHandle);
    gizmoHandleRef.current = gizmoHandle;

    // SỬA (phản hồi thật user, gửi ảnh mẫu tay cầm dịch chuyển Blender: "tạo lại tay cầm theo ảnh vẽ" —
    // ảnh mẫu có 3 ô vuông nhỏ nằm NGAY TRÊN mỗi trục mũi tên (gần gốc, không phải hình vuông CHÉO giữa 2
    // trục như mặc định three.js vẽ cho "XY"/"YZ"/"XZ") + 1 vòng tròn nhỏ ở đúng tâm — three.js không có
    // sẵn kiểu này, tự vẽ thêm bằng buildMoveMidHandles(). Các ô vuông nằm NGAY TRONG phạm vi picker hình
    // trụ vô hình có sẵn của TransformControls (0.3×size dọc mỗi trục — xem pickerTranslate trong
    // TransformControls.js), nên bấm trúng ô vuông THẬT RA đã tự kích hoạt kéo trục đó, không cần thêm
    // logic bắt chuột riêng — thuần hiển thị.
    const moveMidHandles = buildMoveMidHandles();
    moveMidHandles.visible = false;
    scene.add(moveMidHandles);
    moveMidHandlesRef.current = moveMidHandles;

    // SỬA (phản hồi thật user: "em phải tách cho khối cầu ra 1 camera riêng biệt, khi xoay khối 3D mới
    // không ảnh hưởng tới khối cầu được" — xác nhận qua AskUserQuestion: muốn khối cầu ĐÓNG BĂNG hoàn
    // toàn, luôn hiện đúng 1 hình dạng cố định bất kể camera chính xoay góc nào) — bỏ hẳn việc dựng 3 vòng
    // NGAY TRONG scene chính này (vốn dùng chung camera chính nên không thể tách biệt hoàn toàn được) —
    // chuyển sang dựng ở 1 mini-scene + camera THỨ HAI, hoàn toàn độc lập (xem effect "ring gizmo" riêng
    // bên dưới, cùng kiểu với gizmoMountRef/compass góc phải).

    // SỬA (phản hồi thật user: "khoá không cho nhân vật bị kéo vượt ra khỏi thảm") — thảm 3D rộng đúng
    // X: -2.5..2.5, Z: -5..0 (xem buildFlatGroundGeometry/công thức (u-0.5)*5 và -(1-v)*5 ở trên) — nhân
    // vật kéo ra ngoài vùng này sẽ "lơ lửng" ngoài thảm, không hợp lý. KHÔNG kẹp biên ngay trong lúc kéo
    // (objectChange) vì bài học cũ: ghi đè obj.position giữa chừng phá vỡ cách TransformControls tự tính
    // delta bước kéo tiếp theo, gây lệch trục Z (xem comment "kéo về trục Z thì ảnh 2D vị trí sai" bên
    // dưới) — chỉ kẹp biên 1 LẦN DUY NHẤT ngay khi BUÔNG TAY (dragging-changed, value=false), không còn
    // ảnh hưởng gì tới các bước kéo giữa chừng nữa.
    const MAT_HALF_WIDTH = 2.5; // X: -2.5..2.5
    const MAT_DEPTH = 5; // Z: -5..0
    // SỬA (phản hồi thật user: "không có chiều lên xuống à" — thêm trục Y, giới hạn 0..3 world unit để
    // không kéo xuyên sàn (âm) hay bay quá cao mất kiểm soát).
    // SỬA (phản hồi thật user: "kéo nhân vật nam xuống cho chân chạm đất không được" — nhân vật đang ở
    // dáng quỳ (IK chân bẻ gối), elevationY ĐÃ ở 0 sẵn nên không còn chỗ kéo xuống — gốc vấn đề: dáng quỳ
    // chỉ xoay đùi/cẳng chân quanh khớp hông CỐ ĐỊNH, không tự hạ thấp cả khớp hông như quỳ thật, nên đầu
    // gối "lơ lửng" trên sàn thay vì chạm đất. User chọn hướng sửa: nới lỏng giới hạn dưới thành ÂM, cho
    // phép kéo CẢ NGƯỜI (gồm khớp hông) xuống thấp hơn mốc "đứng thẳng" — để tự tay hạ hông xuống tới khi
    // đầu gối chạm sàn trong các dáng quỳ/ngồi xổm. -1.5 đủ sâu cho dáng quỳ thông thường, không cho âm quá
    // đà tới mức nhân vật chìm hẳn xuống dưới lưới sàn mất kiểm soát.
    const MIN_ELEVATION = -1.5;
    const MAX_ELEVATION = 3;
    transformControls.addEventListener("dragging-changed", (event) => {
      draggingTransformRef.current = !!event.value;
      if (event.value) {
        // SỬA (gộp nhân vật) — xoá mốc "lần trước" mỗi khi BẮT ĐẦU 1 lượt kéo mới, tránh objectChange đầu
        // tiên của lượt kéo MỚI lỡ tính delta so với vị trí CUỐI của lượt kéo TRƯỚC (có thể đã lâu/khác
        // hẳn), gây nhảy vị trí sai cho các nhân vật cùng nhóm ngay cú kéo đầu tiên.
        groupDragPrevRef.current = null;
        return; // vừa bắt đầu kéo -- không kẹp, chỉ kẹp lúc buông tay
      }
      // SỬA (phản hồi thật user: "mũi tên vừa kéo di chuyển vừa xoay nhân vật" — race condition: listener
      // pointerdown NỘI BỘ của TransformControls gắn thẳng vào canvas, chạy TRƯỚC handlePointerDown React
      // (bubble phase), nên dù handlePointerDown phát hiện trúng ring và tắt tc.enabled NGAY, sự kiện
      // "dragging-changed(true)" của TransformControls đôi khi đã kịp nổ ra 1 lần. Nếu để handler này chạy
      // tiếp, nó sẽ ghi obj.position (vị trí CŨ, chưa đổi vì enabled=false đã chặn pointermove tiếp theo)
      // ĐÈ LÊN group.position — có thể xoá mất độ dịch chuyển mà pivot xoay X/Z vừa tạo ra. Bỏ qua hẳn nếu
      // đang trong 1 lượt kéo ring (ringDragRef.dragging) hoặc tc đang bị tắt — chắc chắn đây không phải
      // 1 cú kéo dịch chuyển thật.
      if (ringDragRef.current.dragging || !transformControls.enabled) return;
      const obj = transformControls.object; // = gizmoHandle (xem ghi chú gizmoHandleRef)
      const url = attachedCharacterUrlRef.current;
      const group = attachedGroupRef.current;
      if (!obj || !group) return;
      // SỬA (phản hồi thật user: "đã gán nhân vật hay camera lên path thì nó được gắn cố định — dùng tay
      // cầm kéo ra, khi bỏ chuột ra nó lại trở về vị trí cũ trên path — làm 1 nút bên cạnh nút Path, chỉ
      // khi nhấn nút đó mới kéo ra được" — vật thể này ĐANG là đích của 1 path (xem findPathTargetingUrl,
      // SỬA nhiều path: trước đây đọc pathTargetUrlRef toàn cục, giờ phải TÌM đúng path nào trong số nhiều
      // path đang có targetUrl = url này) VÀ chưa mở khoá (pathLocked mặc định true) thì BUÔNG TAY xong tự
      // gọi lại setPathTarget() — hàm đó đã có sẵn toàn bộ logic "đưa về đúng điểm đầu path + áp facing đã
      // chọn + báo ngược state cha", tái dùng thẳng thay vì viết lại. Return SỚM, bỏ qua hẳn phần kẹp biên
      // thảm bên dưới (không liên quan, vật thể không thực sự "ở lại" vị trí vừa kéo để mà cần kẹp biên nó).
      const lockedToPath = url ? findPathTargetingUrl(url) : null;
      if (url && lockedToPath && (group.userData.pathLocked ?? true)) {
        setPathTarget(lockedToPath.id, url);
        return;
      }
      // SỬA (phản hồi thật user: "khối tay cầm gắn vào trong tâm nhân vật tách biệt không dính vào khối
      // cầu" — tay cầm dịch chuyển (gizmoHandle) giờ gắn gần gốc nhân vật (+ handleOffsetY nhỏ, xem
      // HANDLE_HEIGHT_FRACTION — chỉ đủ cao để tránh z-fighting với sàn, SỬA LẦN 2: "khó bắt chuột để di
      // chuyển" phát hiện mũi tên trùng y=0 với mặt sàn), tách hẳn khỏi khối cầu xoay (vẫn ở ngang hông —
      // xem pivot X/Z và gizmoRing loop, KHÔNG đổi) — 2 tay cầm không còn chồng lên nhau.
      // SỬA LẦN 3 (phản hồi thật user, gửi ảnh chụp nhân vật nằm ngửa: "gốc của tay kéo không gắn vào
      // trong tâm nhân vật" — offset trước đây CỘNG THẲNG vào world Y, không xoay theo group.rotation, nên
      // khi nhân vật đã xoay (nằm ngửa/nghiêng qua vòng xoay riêng), tay cầm vẫn trôi theo true-vertical
      // thay vì bám đúng hướng "lên" cục bộ của thân người — tách hẳn khỏi tâm nhân vật nhìn thấy. Xoay
      // offset theo group.rotation (công thức y hệt hipWorld/rotatedHip ở applyRingDrag) — offset giờ có
      // thể có cả thành phần X/Z (không chỉ Y) khi nhân vật nằm nghiêng, nên phải trừ lại ĐỦ CẢ 3 TRỤC khi
      // quy đổi obj.position (tay cầm, đã lệch theo offset) về group.position (chân THẬT) — không chỉ trừ
      // mỗi Y như code cũ (chỉ đúng khi offset thuần đứng, nhân vật chưa xoay gì).
      const handleOffsetY = (group.userData.handleOffsetY as number) ?? 0;
      const rotatedOffset = new THREE.Vector3(0, handleOffsetY, 0).applyEuler(group.rotation);
      const clampedX = Math.min(MAT_HALF_WIDTH, Math.max(-MAT_HALF_WIDTH, obj.position.x - rotatedOffset.x));
      const clampedZ = Math.min(0, Math.max(-MAT_DEPTH, obj.position.z - rotatedOffset.z));
      const clampedElevation = Math.min(MAX_ELEVATION, Math.max(MIN_ELEVATION, obj.position.y - rotatedOffset.y));
      obj.position.x = clampedX + rotatedOffset.x;
      obj.position.z = clampedZ + rotatedOffset.z;
      obj.position.y = clampedElevation + rotatedOffset.y;
      // Đồng bộ ngược sang group THẬT.
      group.position.x = clampedX;
      group.position.z = clampedZ;
      group.position.y = clampedElevation;
      if (!url) return;
      // SỬA (phản hồi thật user, gửi video quay màn hình: "khi kéo nhân vật nam, nhân vật nữ trong thế
      // ngồi bị nhảy lên" — bắt được qua tách frame video: objectChange bên dưới gọi onCharacterMove
      // (setState ở cha) TRÊN MỌI khung hình trong lúc đang kéo (không chỉ lúc buông tay như 3 tay cầm
      // path khác — pathMoveControls/pathPointControls/pathScaleDrag — đã áp dụng "commit on release" từ
      // trước, xem ghi chú ở mấy chỗ đó), kích hoạt effect NẶNG "Dựng lại mannequin" LẶP LẠI LIÊN TỤC
      // trong lúc kéo — effect đó xoá+dựng lại TOÀN BỘ model mọi nhân vật (không riêng nhân vật đang kéo),
      // trong khoảnh khắc dựng lại, nhân vật khác đang có dáng tuỳ chỉnh (vd "ngồi") hiện tạm bind-pose/
      // dáng mặc định TRƯỚC khi dáng ngồi được áp lại — đúng hiện tượng "nhảy lên" 1 khung hình rồi về
      // lại dáng ngồi, bắt được rõ ở frame 238/433 của video. Dời việc báo state cha (report) xuống ĐÚNG 1
      // LẦN DUY NHẤT ở đây (dragging-changed, value=false = buông chuột) — cùng pattern đã áp dụng cho 3
      // tay cầm path kia — bao gồm CẢ các thành viên cùng nhóm (gộp nhân vật/camera), đọc vị trí CUỐI
      // CÙNG của từng người (objectChange bên dưới vẫn di chuyển group.position THẬT của họ real-time,
      // chỉ không còn gọi state cha nữa) thay vì phải tính lại delta.
      // SỬA (cùng lý do ghi ở nhánh thành viên nhóm bên dưới) — chính nhân vật đang bị kéo cũng có thể đang
      // đóng băng dáng tuỳ chỉnh (vd kéo thẳng nhân vật đang ngồi, không qua path/nhóm gì cả) — áp dụng
      // đúng cùng 1 quy tắc: report NHẸ (reportTransform) thay vì report ĐẦY ĐỦ để tránh rebuild xoá mất
      // dáng vừa chỉnh.
      if (frozenPoseUrlsRef.current.has(url)) reportTransform(group, url);
      else reportCharacterOrCameraMove(url, group);
      const myGroupId = getGroupId(url);
      if (myGroupId) {
        for (const otherId of getGroupMemberIds(myGroupId, url)) {
          const og = findCharacterGroupByUrl(otherId) ?? findCameraGroup(otherId);
          if (!og) continue;
          // SỬA (lỗi thật phản hồi user, ảnh chụp: "nhân vật đang ngồi (đã chỉnh dáng tay) tự dưng bị lẳng
          // lên khỏi mặt đất" khi kéo DI CHUYỂN 1 thành viên KHÁC cùng nhóm, vd chiếc xe) — root cause:
          // reportCharacterOrCameraMove gọi onCharacterElevate/onCharacterMove, cả 2 đều setCharacters ở
          // ThreeDBuilderClient.tsx (tạo mảng `characters` MỚI) — kích hoạt effect "Dựng lại mannequin"
          // XOÁ+DỰNG LẠI TOÀN BỘ skeleton của MỌI nhân vật, kể cả nhân vật ĐANG đóng băng dáng tuỳ chỉnh
          // (frozenPoseUrlsRef, xem ghi chú đầy đủ ở đó) KHÔNG liên quan gì tới cú kéo này — skeleton MỚI
          // dựng từ cloneSkeleton() luôn ở bind pose gốc, dáng ngồi+IK vừa chỉnh (chỉ tồn tại trên skeleton
          // CŨ vừa bị xoá, chưa từng lưu vào state `characters`) mất sạch, model lại được auto-scale/đặt lại
          // theo chiều cao BIND POSE (đứng thẳng) trong khi vị trí Y gốc vẫn tính theo điểm neo của dáng
          // ngồi cũ — lệch hẳn khỏi mặt đất. Nhân vật đang đóng băng thì CHỈ cần report CHUYỂN ĐỘNG nhẹ
          // (reportTransform — an toàn, không đụng `characters`) như đã làm cho case path ở propagateGroupMove,
          // không cần/không nên gọi bản ĐẦY ĐỦ ở đây.
          if (frozenPoseUrlsRef.current.has(otherId)) reportTransform(og, otherId);
          else reportCharacterOrCameraMove(otherId, og);
        }
      }
    });
    transformControls.addEventListener("objectChange", () => {
      const obj = transformControls.object; // = gizmoHandle
      const url = attachedCharacterUrlRef.current;
      const group = attachedGroupRef.current;
      if (!obj || !url || !group) return;
      // SỬA (phản hồi thật user: "vòng tròn xoay chỉ để gần 2 nửa đường tròn và có mũi tên xoay thôi") —
      // TransformControls giờ CHỈ còn dùng cho dịch chuyển (luôn setMode("translate") cố định, xem effect
      // dựng renderer) — chế độ xoay tự vẽ riêng (ringDragRef/pickRotateRingAt), không qua đây nữa.
      // Đồng bộ X/Z/Y sang group THẬT mỗi khung kéo. SỬA (phản hồi thật user: "tay cầm gắn vào tâm nhân
      // vật tách biệt không dính khối cầu" + "khó bắt chuột để di chuyển") — handle giờ gắn gần gốc nhân
      // vật (+ handleOffsetY nhỏ, tránh z-fighting với sàn) — xem ghi chú ở attachTranslateHandle.
      // SỬA LẦN 2 (phản hồi thật user: "gốc của tay kéo không gắn vào trong tâm nhân vật" khi nhân vật đã
      // xoay — xem ghi chú đầy đủ ở "dragging-changed" phía trên) — offset giờ XOAY theo group.rotation
      // (có thể lệch cả X/Z, không chỉ Y), nên phải trừ ĐỦ CẢ 3 TRỤC khi quy obj.position (tay cầm) về
      // group.position (chân THẬT), không chỉ trừ mỗi Y như trước.
      const handleOffsetY = (group.userData.handleOffsetY as number) ?? 0;
      const rotatedOffset = new THREE.Vector3(0, handleOffsetY, 0).applyEuler(group.rotation);
      group.position.x = obj.position.x - rotatedOffset.x;
      group.position.z = obj.position.z - rotatedOffset.z;
      group.position.y = obj.position.y - rotatedOffset.y;
      // SỬA (phản hồi thật user, gửi video quay màn hình: "khi kéo nhân vật nam, nhân vật nữ trong thế
      // ngồi bị nhảy lên" — xem ghi chú đầy đủ ở "dragging-changed" phía trên VÀ ở hàm
      // reportCharacterOrCameraMove) — ĐÃ BỎ HẲN 3 lời gọi state cha (onCharacterElevate/reportTransform/
      // onCharacterMove) từng nằm ở đây, gọi LIÊN TỤC mỗi khung hình trong lúc kéo — nguyên nhân kích hoạt
      // effect "Dựng lại mannequin" lặp lại khiến nhân vật khác (đang có dáng tuỳ chỉnh như "ngồi") hiện
      // tạm bind-pose 1 khung hình. objectChange giờ CHỈ còn di chuyển Three.js THẬT (rẻ, mượt, thấy ngay
      // trong lúc kéo) — việc báo lên state cha dời hẳn sang "dragging-changed" lúc buông chuột.
      // SỬA (phản hồi thật user: "làm thêm nút gộp nhân vật... muốn gộp 2 nhân vật lại với nhau" — di
      // chuyển CÙNG NHAU như 1 khối) — kéo gizmo của 1 người trong nhóm (characters[].groupId) thì CỘNG
      // THÊM đúng độ dịch chuyển world (dx/dz/dy vừa tính ở group.position so với lần objectChange TRƯỚC —
      // dùng groupDragPrevRef để nhớ, vì objectChange gọi liên tục mỗi khung kéo, không phải 1 lần) cho
      // group THẬT của từng người còn lại cùng nhóm — CHỈ di chuyển Three.js (báo state cha đã dời sang
      // "dragging-changed", xem ghi chú trên).
      const prev = groupDragPrevRef.current;
      if (prev && prev.url === url) {
        const dx = group.position.x - prev.x;
        const dz = group.position.z - prev.z;
        const dy = group.position.y - prev.y;
        // SỬA (phản hồi thật user: "gộp nhân vật" giờ cho gộp CẢ camera) — myGroupId/thành viên cùng nhóm
        // giờ đọc qua getGroupId/getGroupMemberIds (gộp cả characters[].groupId lẫn camera userData.groupId,
        // xem 2 hàm này cạnh findCameraGroup) thay vì CHỈ lọc charactersRef.current như trước.
        const myGroupId = getGroupId(url);
        if (myGroupId && (dx !== 0 || dz !== 0 || dy !== 0)) {
          for (const otherId of getGroupMemberIds(myGroupId, url)) {
            const og = findCharacterGroupByUrl(otherId) ?? findCameraGroup(otherId);
            if (!og) continue;
            og.position.x += dx;
            og.position.z += dz;
            og.position.y += dy;
          }
        }
      }
      groupDragPrevRef.current = { url, x: group.position.x, z: group.position.z, y: group.position.y };
    });

    let raf = 0;
    function loop() {
      // SỬA (phản hồi thật user: "xây dựng tính năng Motions") — chạy mỗi AnimationMixer 1 lần/khung hình
      // (delta dùng CHUNG 1 THREE.Clock cho mọi mixer, không tạo Clock riêng từng nhân vật — tránh trôi
      // lệch nhịp giữa các nhân vật đang chạy animation khác nhau cùng lúc).
      const motionDelta = motionClockRef.current.getDelta();
      // SỬA (phản hồi thật user, gửi video quay màn hình: "khi nhân vật đang trong tư thế ngồi chọn motion
      // thì đứng lên" — xác nhận qua tách khung hình: KHÔNG phải do syncIKHandlesToCurrentPose (chỉ ĐỌC vị
      // trí, không đụng bone) — gốc lỗi thật là setCharacterMotion(url, null) gọi prevAction?.fadeOut(0.2)
      // để dừng Motion "Ngồi" khi vào chế độ chỉnh dáng IK: three.js AnimationMixer, hễ TỔNG trọng số
      // (weight) của mọi action đang áp vào 1 bone giảm xuống dưới 1 (đúng lúc đang fade-out), sẽ tự ĐIỀN
      // PHẦN TRỌNG SỐ CÒN THIẾU bằng giá trị BIND POSE gốc (tư thế đứng mặc định lúc model chưa chạy
      // animation nào) — nghĩa là trong SUỐT 0.2 giây fade, nhân vật tự trôi dần từ tư thế ngồi NGƯỢC VỀ
      // tư thế đứng, bất kể quả cầu IK đã đồng bộ đúng đến đâu lúc bắt đầu vào chế độ chỉnh. Fix: BỎ QUA
      // hẳn việc update() mixer của ĐÚNG nhân vật đang ở chế độ chỉnh dáng IK (poseEditCharacterUrlRef) —
      // đóng băng NGUYÊN khung xương tại đúng khung hình cuối cùng trước khi fade kịp kéo lệch đi, để chỉnh
      // dáng tay/chân tiếp tục ĐÚNG trên nền tư thế Motion đã áp (vd "Ngồi"), không bị kéo tuột về đứng.
      motionMixersRef.current.forEach((entry, characterUrl) => {
        if (characterUrl === poseEditCharacterUrlRef.current || frozenPoseUrlsRef.current.has(characterUrl)) return;
        entry.mixer.update(motionDelta);
      });
      updateCamera();
      updateMoveMidHandlesFollow();
      updatePathMoveMidHandlesFollow();
      updatePathAnimation(motionDelta);
      updateCameraLookAtFollow();
      syncGizmoVisibility();
      // SỬA (phản hồi thật user: "khi quay và di chuyển camera thì nhân vật phải thay đổi trong camera
      // view" — trước đây previewCameraRef chỉ được đặt vị trí/hướng DUY NHẤT 1 LẦN lúc setCameraView()
      // tạo ra vật thể, kéo/xoay vật thể sau đó bằng gizmo KHÔNG cập nhật previewCameraRef, nên ảnh xem
      // trước đứng yên dù đã kéo camera đi chỗ khác) — mỗi khung hình, nếu vật ĐANG CHỌN là 1 camera, đồng
      // bộ THẲNG world position/quaternion của nó sang previewCameraRef — bám sát real-time theo đúng mọi
      // thao tác kéo (dịch chuyển/xoay), không chỉ lúc vừa tạo.
      const attached = attachedGroupRef.current;
      // SỬA (lỗi thật phát hiện qua ảnh user chụp: "Camera preview" trống trơn ngay khi vừa CHỌN 1 camera
      // — trước đó vẫn hiện bình thường) — matrixWorld của vật thể camera giờ GỒM CẢ scale 0.35 (mới thêm
      // lúc thu nhỏ mô hình camera), mà setFromRotationMatrix() giả định ma trận truyền vào KHÔNG có scale
      // — áp lên ma trận có scale cho ra quaternion sai/không chuẩn hoá, previewCam nhìn sang hướng méo mó
      // (thường lệch hẳn khỏi khung cảnh, ra "trống trơn"). syncPreviewCamFrom() chép thẳng .position/
      // .quaternion CỤC BỘ (= world vì camera luôn con trực tiếp của scene), không qua matrixWorld — cũng
      // tiện đồng bộ LUÔN Lens (focal length -> FOV) mỗi khung hình, phòng trường hợp vừa sửa qua panel.
      // SỬA (phản hồi thật user: "thỉnh thoảng lại bị tình trạng camera preview" — gửi ảnh chụp lúc KHÔNG
      // camera nào đang được chọn (panel bên phải đang ở chế độ mặc định, không có Transform/Lens), nhưng ô
      // "Camera preview" vẫn hiện 1 khung hình nhân vật nhìn cận đứng im — do syncPreviewCamFrom() CHỈ được
      // gọi khi đang CHỌN đúng 1 camera; lúc bỏ chọn, previewCameraRef giữ NGUYÊN vị trí/hướng của lần chọn
      // GẦN NHẤT mãi mãi (render loop thứ 2 ở dưới vẫn render liên tục từ previewCameraRef cũ, không biết
      // là đã lỗi thời) — trông như ảnh "bị kẹt". Khi không có camera nào đang chọn, vẫn tiếp tục đồng bộ từ
      // 1 camera BẤT KỲ còn tồn tại trong cảnh (camera đầu tiên tìm thấy) để ảnh preview luôn LIVE đúng thực
      // tế hiện tại thay vì đứng im theo lần chọn cũ.
      // SỬA (phản hồi thật user: "bàn chưa trong suốt" — xác nhận qua đọc lại code: playCameraMove/Orbit/
      // CutTo đều fallback về camera CUỐI CÙNG (cams[cams.length-1]) khi chưa chọn camera nào, nhưng chỗ
      // này lại fallback về camera ĐẦU TIÊN (.find) — sau nhiều lượt bấm "Tạo" để lại nhiều camera cũ trong
      // cảnh (mỗi lần "camera" tĩnh đều tạo MỚI, không dọn cái cũ), 2 chỗ chọn ra 2 camera KHÁC NHAU: orbit
      // chạy trên camera mới nhất, còn updatePropFadeNearCamera lại kiểm tra vị trí camera CŨ đứng yên —
      // không bao giờ phát hiện đúng va chạm thật. Đổi sang CÙNG quy ước "camera cuối cùng" cho nhất quán.
      const camsInScene = scene.children.filter((c) => c.userData.isCameraObject === true);
      const previewSource =
        attached && attached.userData.isCameraObject === true
          ? attached
          : (camsInScene[camsInScene.length - 1] as THREE.Group | undefined);
      if (previewSource) {
        syncPreviewCamFrom(previewSource);
      }
      renderer.render(scene, camera);
      // Gọi NGAY SAU render chính, CÙNG 1 khung hình — xem khai báo previewRenderRef phía trên để hiểu lý
      // do gộp 2 vòng lặp render lại thành 1 (khử race-condition "màn hình đen lúc di chuyển camera").
      previewRenderRef.current?.();
      raf = requestAnimationFrame(loop);
    }
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      transformControls.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview") — renderer THỨ HAI, độc lập hoàn toàn
  // (canvas riêng, mount vào cameraPreviewMountRef do component cha truyền xuống), render CHUNG đúng 1
  // sceneRef.current nhưng dùng previewCameraRef (camera setCameraView() vừa đặt vị trí/hướng) thay vì
  // camera chính — ra đúng ảnh "camera đang quay được". Ẩn tạm vật thể camera (cameraGizmoGroupRef) trong
  // lúc render preview để không tự quay lại chính mình trong khung hình (đứng NGAY tại vị trí camera).
  useEffect(() => {
    const mount = cameraPreviewMountEl;
    if (!mount) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setClearColor(0x0b1220, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    // SỬA (phản hồi thật user: "trong camera chưa có bóng chỉ có trong 3d" — ô "Camera preview" (và
    // "Enter camera view") dùng RIÊNG renderer này (khác hẳn renderer chính của khung 3D lớn, xem effect
    // dựng scene ở trên) — shadowMap là thuộc tính CỦA TỪNG renderer, không chia sẻ được, nên dù đèn/
    // nhân vật đã bật castShadow, renderer riêng này vẫn phải tự bật lại shadowMap mới đổ bóng được.
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    mount.appendChild(renderer.domElement);
    const resize = () => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h);
      const cam = previewCameraRef.current;
      if (cam) {
        cam.aspect = w / h;
        cam.updateProjectionMatrix();
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    // SỬA (khử race-condition "màn hình đen" — xem lý do đầy đủ ở khai báo previewRenderRef phía trên):
    // KHÔNG còn vòng lặp requestAnimationFrame riêng ở đây nữa — đăng ký 1 hàm render thuần vào
    // previewRenderRef, để vòng lặp CHÍNH (effect dựng scene) gọi đúng 1 lần, NGAY SAU renderer.render()
    // chính, mỗi khung hình — đảm bảo không bao giờ có 2 renderer đọc/ghi visible của CHUNG scene graph
    // cùng lúc nữa.
    previewRenderRef.current = () => {
      const scene = sceneRef.current;
      const cam = previewCameraRef.current;
      if (!scene || !cam) return;
      // SỬA (giờ có THỂ NHIỀU vật thể camera cùng lúc trong cảnh — xem setCameraView) — ẩn tạm TẤT CẢ,
      // không riêng 1 cái, trong lúc render preview, rồi trả lại ĐÚNG visible ban đầu của từng cái (lưu
      // lại trước khi ẩn — SỬA: không được gán cứng về `true` sau khi render, vì "Enter camera view"
      // (xem enterCameraView) chủ động ẩn thân máy của camera ĐANG XEM qua (group.visible=false) — gán
      // cứng về true ở đây sẽ VÔ TÌNH hiện lại ngay thân máy đó mỗi khung hình, phá mất hiệu ứng).
      const cameraObjects = scene.children.filter((c) => c.userData.isCameraObject === true);
      const prevVisible = cameraObjects.map((c) => c.visible);
      for (const c of cameraObjects) c.visible = false;
      renderer.render(scene, cam);
      cameraObjects.forEach((c, i) => {
        c.visible = prevVisible[i];
      });
    };
    return () => {
      if (previewRenderRef.current) previewRenderRef.current = null;
      ro.disconnect();
      renderer.dispose();
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement);
    };
  }, [cameraPreviewMountEl]);

  // SỬA (phản hồi thật user: gizmo "Di chuyển" kẹt ở trạng thái "đang kéo" mãi mãi, tự trôi vị trí) —
  // "an toàn kép" thứ 2: ngoài việc gọi pointerUp(null) ở handlePointerUp của chính khung 3D (bắt được
  // hầu hết trường hợp), lắng nghe THÊM pointerup trên CẢ CỬA SỔ (window) — phòng trường hợp khách thả
  // chuột HẲN RA NGOÀI khung 3D (ra cả phần ảnh 2D, hoặc ngoài trình duyệt) khiến cả canvas lẫn div bọc
  // ngoài đều không bắt được sự kiện thả chuột, this.dragging kẹt true vĩnh viễn.
  useEffect(() => {
    const onWindowPointerUp = () => {
      // An toàn kép y hệt lý do ring/scale bên dưới — phòng thả chuột ngoài khung 3D NGAY lúc đang kéo
      // quả cầu tay cầm IK, nếu không ikDraggingRef kẹt lại, lần orbit/pan tiếp theo sẽ vô tình tiếp tục
      // "kéo tay" theo mặt phẳng cũ dù khách đã buông chuột từ lâu.
      ikDraggingRef.current = null;
      const tc = transformControlsRef.current;
      if (!tc) return;
      tc.pointerUp(null);
      // SỬA (phản hồi thật user: "mũi tên vừa kéo di chuyển vừa xoay") — an toàn kép, phòng trường hợp
      // thả chuột ngoài khung 3D NGAY lúc đang kéo ring (tc.enabled đã tắt tạm ở handlePointerDown) mà
      // không đi qua handlePointerUp/Leave để bật lại.
      // SỬA (giữ nhất quán với handlePointerUp/Leave, bỏ hẳn khái niệm mode) — chỉ bật lại khi còn nhân
      // vật đang được chọn.
      tc.enabled = !!attachedGroupRef.current;
      ringDragRef.current.dragging = false;
      scaleDragRef.current.dragging = false;
      // SỬA (phản hồi thật user: "bên path cũng có chức năng kéo to nhỏ") — an toàn kép y hệt scaleDragRef
      // ở trên, phòng thả chuột ngoài khung 3D lúc đang kéo scale path.
      pathScaleDragRef.current.dragging = false;
      if (pathMoveControlsRef.current) pathMoveControlsRef.current.enabled = !!selectedPathIdRef.current;
    };
    window.addEventListener("pointerup", onWindowPointerUp);
    return () => window.removeEventListener("pointerup", onWindowPointerUp);
  }, []);

  // SỬA (phản hồi thật user: "chọn camera đó sau đó bấm nút Delete trên bàn phím để xoá bỏ camera") —
  // lắng nghe phím Delete/Backspace trên CẢ CỬA SỔ (giống pattern pointerup an toàn kép ở trên, camera có
  // thể đang được chọn dù chuột không nằm trên khung 3D). CHỈ xoá khi vật ĐANG CHỌN là 1 camera
  // (isCameraObject=true) — cố ý KHÔNG áp dụng cho nhân vật/đồ vật (xoá nhân vật đã có nút riêng ở panel,
  // bấm nhầm Delete lúc đang gõ chữ đâu đó không nên vô tình xoá mất nhân vật). Bỏ qua khi phím Delete/
  // Backspace được gõ TRONG 1 ô nhập liệu (input/textarea/contentEditable) — tránh xoá camera trong lúc
  // khách đang gõ số/chữ ở panel bên phải.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // SỬA (phản hồi thật user, ảnh mẫu "Exit camera view (Esc)") — phím Esc thoát "Enter camera view",
      // về lại orbit tự do — kiểm tra TRƯỚC NHẤT (không cần điều kiện gì khác, Esc không gõ được trong ô
      // nhập liệu nên không sợ xung đột như Delete/Backspace bên dưới).
      if (e.key === "Escape") {
        // SỬA (phản hồi thật user: gửi video tham khảo topview.ai, banner "Chọn 1 vật để đặt lên... Huỷ
        // (Esc)") — đang chờ bấm chọn đích cho "Place on object" thì Esc = huỷ chế độ chờ, không đặt gì cả
        // — kiểm tra TRƯỚC MỌI nhánh khác (không có ý nghĩa dùng chung lúc với path/camera view).
        if (placeOnObjectPickPendingUrlRef.current) {
          e.preventDefault();
          exitPlaceOnObjectPickMode();
          return;
        }
        // SỬA (phản hồi thật user, gửi ảnh mẫu banner "Save (Esc)") — đang bật path mode thì Esc = Save
        // (lưu path + thoát editing), kiểm tra TRƯỚC cameraView (không có ý nghĩa dùng chung 1 lúc).
        if (pathModeRef.current) {
          e.preventDefault();
          savePathMode();
          return;
        }
        // SỬA (phản hồi thật user: đồng bộ với banner "Path đã chọn" — Esc cũng bỏ chọn được, không bắt
        // buộc phải bấm nút "Xong" bằng chuột.
        if (selectedPathIdRef.current) {
          e.preventDefault();
          deselectWholePath();
          return;
        }
        if (cameraViewActiveRef.current) {
          e.preventDefault();
          exitCameraView();
        }
        return;
      }
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      // SỬA (phản hồi thật user: "khi bấm xoá trên bàn phím không được") — path đã chọn (xem
      // selectWholePath) không phải attachedGroupRef (đó là nhân vật/camera), nên nhánh Delete/Backspace
      // cũ bên dưới không bao giờ với tới nó — xoá hẳn path (xoá điểm + gỡ hình vẽ khỏi scene, không chỉ
      // cancelPathMode vì path này đã Save xong, không còn ở submode editing) rồi bỏ chọn. SỬA (nhiều
      // path) — tái dùng deletePathInternal (cùng logic disposal, giờ còn phải xoá ĐÚNG entry trong
      // pathsRef + báo lại list cho panel, không chỉ reset 2 ref module-level cũ).
      if (selectedPathIdRef.current) {
        e.preventDefault();
        deletePathInternal(selectedPathIdRef.current);
        return;
      }
      const group = attachedGroupRef.current;
      if (!group) return;
      if (group.userData.isCameraObject === true) {
        e.preventDefault();
        // SỬA (ca biên: xoá ĐÚNG camera đang "đứng trong" qua Enter camera view) — thoát camera view TRƯỚC
        // khi xoá, không thì cameraViewActiveRef giữ tham chiếu tới 1 group đã bị remove khỏi scene, khung
        // chính đứng hình tại vị trí cũ mãi mãi (updateCamera vẫn đọc matrixWorld của group đã mồ côi).
        if (cameraViewActiveRef.current === group) exitCameraView();
        sceneRef.current?.remove(group);
        deselectCharacter();
        onCamerasChanged?.(countCameraObjects());
        reportCamerasList();
        return;
      }
      // SỬA (phản hồi thật user: "hiện tại nhân vật vẫn chưa xoá bằng nhấn nút trên bàn phím được") —
      // nhân vật KHÔNG tự xoá group khỏi scene ở đây như camera (xem khai báo onCharacterDeleteRequest) —
      // chỉ báo ngược url lên CHA để cha xoá khỏi mảng `characters`, effect "Dựng lại mannequin" tự lo
      // phần dọn dẹp group thật khi `characters` đổi. deselectCharacter() ngay sau đó để gizmo không còn
      // trỏ vào 1 group sắp bị xoá.
      const characterUrl = attachedCharacterUrlRef.current;
      if (characterUrl && onCharacterDeleteRequest) {
        e.preventDefault();
        onCharacterDeleteRequest(characterUrl);
        deselectCharacter();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // SỬA (phản hồi thật user: gửi ảnh mẫu gizmo trục X/Y/Z tự xoay theo góc camera + nút "Reset view",
  // xác nhận muốn bản TỰ XOAY THEO CAMERA THẬT kiểu Blender/CAD, không phải bản tĩnh) — dựng 1 renderer +
  // scene + camera trực giao (orthographic) THỨ HAI, hoàn toàn độc lập với renderer chính (khung 3D lớn),
  // chỉ để vẽ 6 quả cầu trục ±X/±Y/±Z. Mỗi khung hình đọc CHÍNH inspectAzimuthRef/inspectPitchRef (dùng
  // chung với camera chính, xem updateCamera ở effect [] phía trên) để đặt camera gizmo cùng góc — gizmo
  // tự xoay khớp 100% với góc nhìn chính mà không cần đồng bộ state/props gì thêm. Bấm vào 1 quả cầu ->
  // raycast trong scene NHỎ này -> set thẳng inspectAzimuthRef/inspectPitchRef sang góc chuẩn tương ứng
  // (camera CHÍNH đọc đúng 2 ref này mỗi khung hình nên tự nhảy theo ngay, không cần gọi gì thêm).
  useEffect(() => {
    const mount = gizmoMountRef.current;
    if (!mount) return;
    const SIZE = 84;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(SIZE, SIZE);
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const FRUSTUM = 2.6;
    const camera = new THREE.OrthographicCamera(-FRUSTUM / 2, FRUSTUM / 2, FRUSTUM / 2, -FRUSTUM / 2, 0.1, 10);

    type AxisDef = { label: string; dir: THREE.Vector3; color: string; solid: boolean; azimuth: number; pitch: number };
    // SIDE_PITCH: góc nghiêng nhẹ cho các hướng ngang (X/-X/Z/-Z) — không dùng pitch=0 tuyệt đối vì
    // handleWheel/MIN_PITCH đã giới hạn pitch thật trong [10°, 85°], tránh camera chính "giật" về biên
    // ngay sau khi bấm. TOP_PITCH=85° đứng cho cả Y/-Y vì cảnh chỉ có 1 mặt sàn, không có "góc nhìn từ
    // dưới sàn lên" có ý nghĩa gì để phân biệt riêng 2 hướng này.
    const SIDE_PITCH = (20 * Math.PI) / 180;
    const TOP_PITCH = (85 * Math.PI) / 180;
    const axes: AxisDef[] = [
      { label: "Y", dir: new THREE.Vector3(0, 1, 0), color: "#4ade80", solid: true, azimuth: 0, pitch: TOP_PITCH },
      { label: "-Y", dir: new THREE.Vector3(0, -1, 0), color: "#4ade80", solid: false, azimuth: 0, pitch: TOP_PITCH },
      { label: "X", dir: new THREE.Vector3(1, 0, 0), color: "#f87171", solid: true, azimuth: Math.PI / 2, pitch: SIDE_PITCH },
      { label: "-X", dir: new THREE.Vector3(-1, 0, 0), color: "#f87171", solid: false, azimuth: -Math.PI / 2, pitch: SIDE_PITCH },
      { label: "Z", dir: new THREE.Vector3(0, 0, 1), color: "#60a5fa", solid: true, azimuth: 0, pitch: SIDE_PITCH },
      { label: "-Z", dir: new THREE.Vector3(0, 0, -1), color: "#60a5fa", solid: false, azimuth: Math.PI, pitch: SIDE_PITCH },
    ];

    function makeBallTexture(label: string, color: string, solid: boolean): THREE.CanvasTexture {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext("2d")!;
      ctx.beginPath();
      ctx.arc(32, 32, 27, 0, Math.PI * 2);
      if (solid) {
        ctx.fillStyle = color;
        ctx.fill();
      } else {
        ctx.fillStyle = "#18181b";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = color;
        ctx.stroke();
      }
      ctx.fillStyle = solid ? "#09090b" : color;
      ctx.font = "bold 22px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, 32, 34);
      return new THREE.CanvasTexture(canvas);
    }

    const ballSprites: { sprite: THREE.Sprite; axis: AxisDef }[] = [];
    for (const axis of axes) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), axis.dir.clone().multiplyScalar(0.8)]);
      const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: axis.color }));
      scene.add(line);

      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeBallTexture(axis.label, axis.color, axis.solid), depthTest: false }));
      sprite.scale.set(0.46, 0.46, 1);
      sprite.position.copy(axis.dir).multiplyScalar(0.95);
      scene.add(sprite);
      ballSprites.push({ sprite, axis });
    }

    const GIZMO_DIST = 2.2;
    let raf = 0;
    function loop() {
      const az = inspectAzimuthRef.current;
      const pitch = inspectPitchRef.current;
      camera.position.set(
        Math.sin(az) * Math.cos(pitch) * GIZMO_DIST,
        Math.sin(pitch) * GIZMO_DIST,
        Math.cos(az) * Math.cos(pitch) * GIZMO_DIST
      );
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    }
    loop();

    const raycaster = new THREE.Raycaster();
    function onPointerDown(e: PointerEvent) {
      e.stopPropagation();
      const rect = renderer.domElement.getBoundingClientRect();
      const mouse = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(ballSprites.map((b) => b.sprite));
      if (hits.length === 0) return;
      const hitBall = ballSprites.find((b) => b.sprite === hits[0].object);
      if (!hitBall) return;
      inspectAzimuthRef.current = hitBall.axis.azimuth;
      inspectPitchRef.current = hitBall.axis.pitch;
    }
    renderer.domElement.addEventListener("pointerdown", onPointerDown);

    return () => {
      cancelAnimationFrame(raf);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
  }, []);

  // SỬA (phản hồi thật user: "em phải tách cho khối cầu ra 1 camera riêng biệt nữa, khi xoay khối 3D mới
  // không ảnh hưởng tới khối cầu được" — xác nhận qua AskUserQuestion: muốn khối cầu ĐÓNG BĂNG hoàn toàn,
  // dù xoay camera chính góc nào cũng hiện đúng 1 hình dạng cố định) — dựng renderer/scene/camera THỨ BA
  // (độc lập hoàn toàn với renderer chính VÀ với renderer của compass góc phải ở effect trên), chỉ để vẽ
  // 3 vòng tròn xoay — camera ở đây CHỈ đặt vị trí 1 LẦN DUY NHẤT lúc mount rồi đứng yên MÃI MÃI (không
  // đọc inspectAzimuthRef/inspectPitchRef như camera chính hay camera compass), nên hình chiếu luôn giống
  // hệt nhau bất kể camera chính xoay góc nào. Canvas nhỏ này được đặt bằng CSS (left/top, tính bằng cách
  // chiếu toạ độ hông nhân vật đang chọn lên màn hình qua camera CHÍNH) để luôn "dính" đúng vị trí nhân
  // vật, dù bản thân nó render hoàn toàn tách biệt.
  useEffect(() => {
    const mount = gizmoRingMountRef.current;
    const wrap = gizmoRingWrapRef.current;
    if (!mount || !wrap) return;
    // SỬA (phản hồi thật user, gửi ảnh mẫu khối cầu rõ ràng: "khối cầu thay đổi góc nhìn cho dễ nhận biết
    // hơn" — tăng khung hiển thị to hơn hẳn (160 -> 220) để nhìn rõ 3 vòng, không còn lẫn vào các chi tiết
    // khác xung quanh.
    const SIZE = GIZMO_RING_SIZE;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(SIZE, SIZE);
    mount.appendChild(renderer.domElement);
    gizmoRingRendererRef.current = renderer;

    const scene = new THREE.Scene();
    gizmoRingSceneRef.current = scene;
    const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 10);
    // Đặt camera 1 LẦN DUY NHẤT rồi đứng yên mãi mãi — KHÔNG đọc ref nào của camera chính (đây chính là
    // điểm mấu chốt khiến khối cầu đứng yên tuyệt đối dù camera chính xoay góc nào). SỬA (phản hồi thật
    // user: "đặt hình cầu theo trục z" — azimuth = 0 nghĩa là camera nằm ĐÚNG trên trục Z (vị trí
    // (0, y, dist)), nhìn thẳng dọc trục Z vào gốc toạ độ — vòng xanh lá (vuông góc trục Z) nhờ vậy đối
    // diện thẳng camera, hiện ra tròn đều HOÀN HẢO, không méo chút nào. Vẫn giữ pitch để vòng đỏ/xanh
    // dương đủ nghiêng, hiện rõ dạng elip thay vì dẹt thành đường thẳng.
    // SỬA (phản hồi thật user: "đặt thấp xuống thêm 1 ít" — giảm pitch 28° -> 18° để camera hạ thấp độ
    // cao xuống (y ≈ sin(pitch)*GIZMO_DIST), nhìn gần ngang tầm khối cầu hơn. SỬA LẦN 2 (phản hồi thật
    // user: "thêm 1 chút xíu nữa") — giảm tiếp 18° -> 12°.
    // SỬA (phản hồi thật user: "xoay sang trái 1 tý xíu" — thêm góc azimuth nhỏ, lệch khỏi đúng trục Z).
    // SỬA LẦN 4 (phản hồi thật user, phân tích lại lịch sử sửa billboard: "nguyên nhân khó quan sát ở
    // vòng tròn billboard là do dồn cả 3 cung vào 1 mặt phẳng DUY NHẤT nên không còn đại diện đúng trục
    // thật nào — còn lý do PHẢI bỏ hình cầu gốc trước đây là góc camera CHÍNH xoay lung tung khiến 1 vòng
    // hay bị nhìn nghiêng cạnh. Nhận ra: camera của khối cầu này KHÔNG PHẢI camera chính — nó đứng yên
    // TUYỆT ĐỐI 1 lần duy nhất (xem comment trên). Nghĩa là độ "bẹt" của mỗi vòng trục ở ĐÂY là 1 HẰNG SỐ
    // cố định, không đổi theo người dùng xoay view — chỉ cần chọn 1 góc camera tốt DUY NHẤT (tune 1 lần)
    // là giải quyết dứt điểm, không cần billboard nữa) — khôi phục pitch khác 0 (12°, đúng giá trị đã
    // tune kỹ trước khi bị billboard ghi đè) để không vòng nào nhìn thẳng góc 90° (dẹt hẳn) từ camera này.
    const az = (-12 * Math.PI) / 180;
    const pitch = (12 * Math.PI) / 180;
    const GIZMO_DIST = 1.7;
    camera.position.set(Math.sin(az) * Math.cos(pitch) * GIZMO_DIST, Math.sin(pitch) * GIZMO_DIST, Math.cos(az) * Math.cos(pitch) * GIZMO_DIST);
    camera.lookAt(0, 0, 0);
    gizmoRingCameraRef.current = camera;

    const RADIUS = 0.5;
    // SỬA (phản hồi thật user, gửi ảnh mẫu Blender "3 nửa đường tròn, xanh dương=Y, đỏ=nằm ngửa,
    // xanh lá=nằm nghiêng") — bỏ hẳn facing dùng CHUNG (billboard, cả 3 cung đồng phẳng) — mỗi cung giờ
    // nằm THẬT trên mặt phẳng vuông góc trục mà nó đại diện (y hệt khối cầu gốc, chỉ khác là mỗi cung chỉ
    // vẽ NỬA vòng 180° thay vì đủ 360°). buildArcRing vẽ mặc định trong mặt phẳng XZ (pháp tuyến Y) —
    // quaternion riêng cho mỗi trục xoay pháp tuyến đó về đúng hướng X/Y/Z thật.
    const yQuat = new THREE.Quaternion(); // Y: không cần xoay, mặt phẳng XZ mặc định đã đúng pháp tuyến Y
    const xQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0));
    const zQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1));
    // Mỗi trục chỉ vẽ NỬA hướng về phía camera (180° quanh điểm trên mặt phẳng đó gần camera nhất) —
    // luôn là nửa "nhìn thấy rõ nhất" từ góc camera cố định này, không chọn tay 1 hướng cố định chung.
    function frontHalf(quat: THREE.Quaternion): [number, number] {
      const localDir = camera.position.clone().normalize().applyQuaternion(quat.clone().invert());
      const center = Math.atan2(localDir.z, localDir.x);
      return [center - Math.PI / 2, center + Math.PI / 2];
    }
    const [xStart, xEnd] = frontHalf(xQuat);
    const [yStart, yEnd] = frontHalf(yQuat);
    const [zStart, zEnd] = frontHalf(zQuat);
    // Giữ ĐÚNG mapping ref↔trục đã có từ trước (pitchRingRef=X, rotateRingRef=Y, rollRingRef=Z — xem các
    // chỗ dùng mảng ["x", pitchRingRef]/["y", rotateRingRef]/["z", rollRingRef] bên dưới). baseStart/
    // baseEnd lưu lại range NỬA VÒNG mặc định để updateRingHover revert về đúng hình dạng này khi tắt
    // hover (xem updateRingHover — hover phồng cung thành vòng tròn 360° đầy, hover ra lại thu về nửa).
    const pitchRing = buildArcRing(RADIUS, 0xef4444, xStart, xEnd, xQuat); // đỏ — X, "nằm ngửa"
    pitchRing.userData.baseStart = xStart;
    pitchRing.userData.baseEnd = xEnd;
    pitchRing.visible = true;
    scene.add(pitchRing);
    pitchRingRef.current = pitchRing;
    const rotateRing = buildArcRing(RADIUS, 0x22d3ee, yStart, yEnd, yQuat); // cyan — Y, "quay đứng"
    rotateRing.userData.baseStart = yStart;
    rotateRing.userData.baseEnd = yEnd;
    rotateRing.visible = true;
    scene.add(rotateRing);
    rotateRingRef.current = rotateRing;
    const rollRing = buildArcRing(RADIUS, 0x22c55e, zStart, zEnd, zQuat); // xanh lá — Z, "nằm nghiêng"
    rollRing.userData.baseStart = zStart;
    rollRing.userData.baseEnd = zEnd;
    rollRing.visible = true;
    scene.add(rollRing);
    rollRingRef.current = rollRing;

    // SỬA (phản hồi thật user: "khi mũi tên và quả cầu sáng lên điều khiển chuột như bị đơ" — khung
    // overlay 220×220 (gizmoRingWrapRef) có pointer-events:auto nên CHẶN HẾT sự kiện chuột trong cả vùng
    // hình vuông đó, kể cả chỗ không có vòng tròn nào (canvas nền trong suốt) — vì tay cầm dịch chuyển vừa
    // quay lại ngang hông (trùng vị trí overlay này), mũi tên bên dưới bị overlay "nuốt" mất click/hover,
    // tưởng như bị đơ. Bỏ hẳn listener trên canvas mini này — overlay giờ pointer-events:none (xem JSX),
    // việc bấm/kéo ring chuyển hẳn sang xử lý từ canvas CHÍNH (xem handlePointerDown/Move chính, vẫn dùng
    // pickGizmoRingAt/beginRingDrag/applyRingDrag y hệt, chỉ đổi nơi gọi).
    const mainMount = mountRef.current;
    const hipWorld = new THREE.Vector3();
    const ndc = new THREE.Vector3();
    let raf = 0;
    function loop() {
      if (!wrap) return;
      const group = attachedGroupRef.current;
      const mainCamera = cameraRef.current;
      // SỬA (phản hồi thật user: "bỏ nút Di chuyển/Xoay, hiện luôn cả 2" — khối cầu giờ hiện LUÔN khi có
      // nhân vật được chọn, không còn phụ thuộc mode nữa; việc ẩn/hiện qua lại giữa tay cầm dịch chuyển và
      // vòng xoay chuyển hẳn sang syncGizmoVisibility() (dựa theo HOVER), xem hàm đó.
      // SỬA (phản hồi thật user: "khi ô hiển thị Exit camera thì không hiển thị xoay" — đang XEM XUYÊN QUA
      // đúng camera đang được chọn (group === cameraViewActiveRef.current) thì group.position gần như
      // TRÙNG với vị trí mainCamera (vì camera chính đã copy position/quaternion từ chính group này, xem
      // nhánh viewingCam trong updateCamera()) — project() 1 điểm gần như nằm NGAY TẠI mắt camera lên
      // chính camera đó cho ra toạ độ suy biến (gần chia cho khoảng cách ~0), khiến vòng xoay/tay cầm hiện
      // sai vị trí (trôi vào giữa khung hình, trùng lên nhân vật, trông như "mất 1 phần vòng tròn"). Ẩn hẳn
      // overlay trong trường hợp này — xoay/di chuyển camera đang đứng trong nó qua gizmo không có ý nghĩa,
      // đã có "Control camera" (kéo chuột xoay góc nhìn) lo việc đó.
      // SỬA (phản hồi thật user: "bấm lại nhân vật đang chuyển động thì hiện bảng thông số Tốc độ/Trim/
      // Mirror NỔI ngay cạnh nhân vật, kéo di chuyển được") — dùng LẠI đúng khối chiếu toạ độ hông nhân vật
      // lên màn hình (hipWorld/ndc/px/py) đã tính sẵn cho khối cầu xoay ở trên, chỉ đặt thêm vị trí cho
      // khung bảng nổi (motionPanelWrapRef) lệch sang phải 1 khoảng cố định + cộng thêm offset người dùng
      // tự kéo (motionPanelDragOffsetRef, xem JSX phần header bảng nổi) — chỉ hiện khi motionPanelOpenRef
      // bật (bấm lại đúng nhân vật đang có động tác active, xem handlePointerDown).
      const motionPanelWrap = motionPanelWrapRef.current;
      if (group && cameraViewActiveRef.current === group) {
        wrap.style.display = "none";
        if (motionPanelWrap) motionPanelWrap.style.display = "none";
      } else if (group && mainCamera && mainMount) {
        // SỬA (phản hồi thật user: "gắn tâm khối cầu nằm trên tâm nhân vật để khi xoay khối cầu không dời
        // khỏi nhân vật" — bản trước CỘNG THẲNG hipOffsetY theo true world Y, không tính tới hướng XOAY
        // hiện tại của nhân vật (group.rotation) — khi nhân vật đã xoay (nằm ngửa/nằm nghiêng), điểm hông
        // THẬT trong không gian lệch khỏi công thức cũ, khiến khối cầu trôi khỏi đúng vị trí hông. Xoay
        // offset theo group.rotation trước khi cộng — công thức y hệt pivotWorld ở beginRingDrag/
        // applyRingDrag, đảm bảo khối cầu luôn bám đúng hông dù nhân vật ở tư thế nào.
        // SỬA LẦN 2 (phản hồi thật user: "chuyển vòng tròn xuống dưới chân" — CHỈ đổi vị trí HIỂN THỊ của
        // vòng tròn (overlay theo dõi) xuống ngang chân (y=0, gốc group) thay vì ngang hông — KHÔNG đụng
        // tới điểm TÂM XOAY thật (pivotWorld ở beginRingDrag/applyRingDrag vẫn giữ nguyên ở hông theo đúng
        // yêu cầu trước đó "lấy gốc vector làm tâm"), 2 việc độc lập nhau.
        // SỬA LẦN 3 (phản hồi thật user: "chuyển lên tâm của nhân vật" — đổi lại vị trí HIỂN THỊ lên ngang
        // hipOffsetY (≈52% chiều cao, xem HIP_HEIGHT_FRACTION — đúng tâm thân người), vẫn CHỈ đổi overlay
        // hiển thị, không đụng tới pivotWorld (tâm xoay thật) ở beginRingDrag/applyRingDrag.
        const hipOffsetY = (group.userData.hipOffsetY as number) ?? 0;
        hipWorld.set(0, hipOffsetY, 0).applyEuler(group.rotation).add(group.position);
        ndc.copy(hipWorld).project(mainCamera);
        if (ndc.z < 1) {
          const rect = mainMount.getBoundingClientRect();
          const px = ((ndc.x + 1) / 2) * rect.width;
          const py = ((1 - ndc.y) / 2) * rect.height;
          wrap.style.display = "block";
          wrap.style.left = `${px - SIZE / 2}px`;
          wrap.style.top = `${py - SIZE / 2}px`;
          if (motionPanelWrap) {
            if (motionPanelOpenRef.current) {
              const offset = motionPanelDragOffsetRef.current;
              motionPanelWrap.style.display = "block";
              motionPanelWrap.style.left = `${px + SIZE / 2 + 16 + offset.x}px`;
              motionPanelWrap.style.top = `${py - 110 + offset.y}px`;
            } else {
              motionPanelWrap.style.display = "none";
            }
          }
        } else {
          wrap.style.display = "none";
          if (motionPanelWrap) motionPanelWrap.style.display = "none";
        }
      } else {
        wrap.style.display = "none";
        if (motionPanelWrap) motionPanelWrap.style.display = "none";
      }
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    }
    loop();

    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
  }, []);

  // Dựng lại mannequin mỗi khi danh sách nhân vật/vị trí đổi — xoá hết group cũ, thêm lại từ đầu (đơn
  // giản hơn diff từng người, số lượng tối đa 5 nên không đáng lo hiệu năng — xem mục 18.4).
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    // Đang kéo gizmo "Di chuyển" (xem transformControls ở trên) — KHÔNG dựng lại mannequin giữa chừng,
    // vì mỗi lần kéo đều gọi onCharacterMove cập nhật locationPositions ở cha, khiến characters đổi
    // reference liên tục; dựng lại sẽ phá huỷ đúng group đang gắn gizmo, làm gizmo "rơi" khỏi người
    // đang kéo. Bỏ qua lần này, effect sẽ tự chạy lại đúng 1 lần sau khi thả chuột (characters đổi).
    // SỬA (phản hồi thật user: "vòng cung không xoay theo nhân vật" — kéo cung đỏ/xanh dương cũng gọi
    // onCharacterRotateX/Z mỗi khung hình y hệt translate, nên CŨNG phải chặn dựng lại mannequin giữa
    // chừng, nếu không showRotateRingsFor trong nhánh "dựng lại" bên dưới sẽ VÔ TÌNH đồng bộ lại hướng
    // cung theo nhân vật mỗi khung, phá mất đúng yêu cầu "đứng yên, không xoay theo").
    if (draggingTransformRef.current || ringDragRef.current.dragging) return;
    let cancelled = false;
    (async () => {
      // SỬA (phản hồi thật user: "3D Builder" mỗi nhân vật có thể dùng 1 model .glb khác nhau, không
      // còn chắc chắn CHUNG 1 template nữa) — tải TRƯỚC mọi model khác nhau đang được dùng tới (thường
      // chỉ 1, như mọi nơi gọi cũ; "3D Builder" có thể có nhiều), Map theo modelUrl -> template.
      const distinctModelUrls = Array.from(new Set(characters.map((ch) => ch.modelUrl ?? "/models/man.glb")));
      const templates = new Map<string, { scene: THREE.Group; animations: THREE.AnimationClip[] }>();
      await Promise.all(
        distinctModelUrls.map(async (modelUrl) => {
          const t = await loadManModel(modelUrl).catch(() => null);
          if (t) templates.set(modelUrl, t);
        })
      );
      if (cancelled) return;
      const sc = sceneRef.current;
      if (!sc) return;
      // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview": "hiển thị tất cả các camera đã chọn
      // tại khu vực làm việc") — vật thể camera (xem setCameraView) CŨNG gắn isCharacterMannequin=true để
      // dùng chung hệ thống bấm-chọn/kéo gizmo có sẵn (xem isCameraObject), nên PHẢI loại trừ khỏi lần dọn
      // dẹp này — nếu không, mỗi lần characters đổi (thêm/xoá/kéo xong 1 nhân vật) sẽ xoá sạch MỌI camera
      // đã đặt trước đó theo đúng nghĩa đen, trái với yêu cầu "tất cả camera phải ở lại".
      const old = sc.children.filter((c) => c.userData.isCharacterMannequin && !c.userData.isCameraObject);
      // SỬA (phản hồi thật user: "kéo tay... lưu dáng... gọi lại bằng tên") — chụp lại dáng tay ĐANG DANG
      // DỞ (chưa lưu tên) của MỌI nhân vật hiện có TRƯỚC KHI xoá group cũ — các Bone này sắp bị gỡ khỏi
      // scene nhưng JS object vẫn còn sống trong bộ nhớ (remove() chỉ gỡ khỏi scene graph, không phá huỷ
      // object) nên đọc quaternion hiện tại vẫn đúng. Khôi phục lại SAU khi dựng skeleton mới cho đúng
      // nhân vật đó (xem bên dưới) — tránh lặp lại đúng lớp bug "quên seed lại state qua lần dựng lại" đã
      // gặp nhiều lần với pathFacing/preFacingRotationY/pathLocked trước đây trong file này.
      const oldArmPoseSnapshots = new Map<string, Record<string, [number, number, number, number]>>();
      for (const [url, entry] of characterIKRef.current) oldArmPoseSnapshots.set(url, snapshotPoseBones(entry));
      // SỬA (lỗi thật phản hồi user, video: "chọn ngồi, chỉnh thêm dáng ở Motions, sau đó chọn moto, khi
      // moto xuất hiện thì nhân vật bị nâng lên khỏi mặt đất") — root cause: oldArmPoseSnapshots (ngay trên)
      // CHỈ chụp quaternion của tay/chân/ngón/spine/neck (xem snapshotPoseBones), KHÔNG BAO GIỜ đụng tới
      // xương gốc "Hips" — mà clip "Ngồi" hạ thấp người xuống bằng cách DỊCH CHUYỂN (position, không chỉ
      // xoay) chính xương Hips này xuống thấp (root motion). Thêm 1 nhân vật/prop MỚI vào cảnh (addCharacter)
      // chỉ đơn giản setCharacters([...prev, mới]) nhưng vẫn đổi reference `characters` → kích hoạt NGUYÊN effect
      // "Dựng lại mannequin" này cho MỌI nhân vật đã có, kể cả Nam đang đóng băng dáng Ngồi+IK — skeleton MỚI
      // dựng ở bind pose (Hips đứng thẳng, CHƯA hạ xuống), oldArmPoseSnapshots chỉ khôi phục lại góc xoay
      // tay/chân (đã bị kéo dạng ra) nhưng KHÔNG khôi phục vị trí Hips đã hạ thấp → hông ở ĐÚNG độ cao ĐỨNG
      // trong khi chân lại xoay theo tư thế NGỒI/dạng rộng bên dưới — nhìn như bị nhấc bổng khỏi mặt đất.
      // Chụp THÊM vị trí + góc xoay của riêng xương Hips (tìm theo tên, các rig Mixamo đặt tên khác nhau)
      // ngay tại đây, khôi phục lại cùng lúc với oldArmPoseSnapshots bên dưới.
      const HIPS_BONE_NAMES = ["Hips", "mixamorigHips", "mixamorig:Hips"];
      const oldHipsSnapshots = new Map<string, { position: THREE.Vector3; quaternion: THREE.Quaternion }>();
      for (const [url, entry] of characterIKRef.current) {
        const hips = entry.mesh.skeleton.bones.find((b) => HIPS_BONE_NAMES.includes(b.name));
        if (hips) oldHipsSnapshots.set(url, { position: hips.position.clone(), quaternion: hips.quaternion.clone() });
      }
      characterIKRef.current.clear();
      ikHandleMeshesRef.current = [];
      old.forEach((c) => sc.remove(c));
      // SỬA (phản hồi thật user: gửi ảnh "khi xóa nhân vật mà bảng này vẫn còn" — xoá NHÂN VẬT CUỐI CÙNG
      // (hoặc nhân vật đang gắn gizmo/đang chỉnh dáng tay) khiến `characters` rỗng → distinctModelUrls
      // rỗng → templates.size === 0 → effect return SỚM ngay dưới đây, TRƯỚC KHI chạy tới nhánh tháo gizmo/
      // đóng bảng IK (vốn nằm ở cuối effect, sau đoạn dựng lại từng nhân vật) — attachedCharacterUrlRef/
      // poseEditCharacterUrlRef bị bỏ quên, vẫn trỏ tới nhân vật đã xoá, nên "Motions"/"✕ Bỏ chọn" + mũi
      // tên gizmo tiếp tục hiện trên khung 3D trống trơn, còn bảng "CHỈNH DÁNG TOÀN THÂN (IK)" thì chỉ
      // đóng được nhờ phía cha gọi exitHandPoseMode() riêng (xem removeCharacter ở ThreeDBuilderClient.tsx)
      // — dọn NGAY TẠI ĐÂY, trước khi return, để không phụ thuộc có ai gọi từ ngoài vào hay không.
      if (attachedCharacterUrlRef.current && !characters.some((c) => c.url === attachedCharacterUrlRef.current)) {
        attachedGroupRef.current = null;
        const tc = transformControlsRef.current;
        tc?.detach();
        if (tc) tc.getHelper().visible = false;
        hideRotateRings();
        attachedCharacterUrlRef.current = null;
        onCharacterSelect?.(null);
      }
      if (poseEditCharacterUrlRef.current && !characters.some((c) => c.url === poseEditCharacterUrlRef.current)) {
        exitHandPoseMode();
      }
      if (templates.size === 0) return; // không model .glb nào tải được — bỏ qua, không chặn khung 3D còn lại

      const SPREAD_X = 5;
      const SPREAD_Z = 5;
      // Scale theo CHIỀU CAO thật của TỪNG model (đo riêng mỗi template, vì các model Mixamo có thể cao
      // thấp khác nhau — Trẻ em thấp hơn Người lớn thật) — TARGET_HEIGHT=1.6 khớp đúng cỡ mannequin cũ
      // (3.8 đơn vị gốc × scale 0.42 ≈ 1.6), không đổi tỉ lệ so với lưới địa hình 5×5 đã quen mắt.
      // SỬA (phản hồi thật user: "phải lấy mặt đất gốc toạ độ y bằng 0") — trước đây TIN gốc model đã
      // nằm đúng ở chân (min.y≈0, dựa theo ghi chú ở LightSphereModal.tsx) nên đặt thẳng position.y=0,
      // KHÔNG tự đo lại — không chắc chắn, rủi ro model/máy nhân bản (SkeletonUtils.clone trên rig) lệch
      // gốc khiến chân lơ lửng hoặc chìm xuống đất. Giờ ĐO LẠI min.y thật của model rồi tính groundOffset
      // bù trực tiếp, đảm bảo chân LUÔN chạm đúng y=0 world, không phụ thuộc giả định về gốc toạ độ gốc.
      const TARGET_HEIGHT = characterHeightUnits;
      // SỬA (phản hồi thật user: "tạo Props" — xem ghi chú đầy đủ ở PositionedCharacter.rawScale) — model
      // nào có rawScale=true (đồ vật, không phải nhân vật) thì BỎ QUA hẳn việc tự đo-co-giãn-theo-chiều-
      // cao, giữ nguyên tỉ lệ gốc (scale=1) — dùng scaleX/Y/Z riêng (đặt qua preset.scale) làm hệ số quy
      // đổi mét thật -> world unit thay thế. 1 modelUrl chỉ dùng cho 1 LOẠI (nhân vật HOẶC đồ vật), không
      // trộn lẫn, nên tra theo nhân vật ĐẦU TIÊN dùng đúng url đó là đủ xác định.
      const templateMeta = new Map<string, { scale: number; groundOffset: number; effectiveHeight: number }>();
      for (const [modelUrl, template] of templates) {
        const box = new THREE.Box3().setFromObject(template.scene);
        const size = new THREE.Vector3();
        box.getSize(size);
        const isRawScale = characters.find((c) => (c.modelUrl ?? "/models/man.glb") === modelUrl)?.rawScale ?? false;
        const scale = isRawScale ? 1 : size.y > 0 ? TARGET_HEIGHT / size.y : 1;
        // SỬA (cùng lý do rawScale — xem ghi chú ở PositionedCharacter.rawScale) — hông/tay cầm dịch
        // chuyển trước giờ LUÔN đặt theo TARGET_HEIGHT (đúng cho nhân vật, vì scale đã ép CHIỀU CAO THẬT
        // về đúng TARGET_HEIGHT) — với đồ vật (rawScale=true, scale=1, KHÔNG ép chiều cao), TARGET_HEIGHT
        // hoàn toàn sai (vd ghế cao ~0.45 world unit lại đặt tay cầm theo tỉ lệ người lớn 1.0 → tay cầm
        // trôi lên lơ lửng phía trên ghế). effectiveHeight = scale × size.y = chiều cao THẬT đã render ra
        // (đúng = TARGET_HEIGHT cho nhân vật do công thức scale ở trên, đúng = chiều cao gốc model cho đồ
        // vật do scale=1) — dùng chung 1 công thức cho cả 2 loại, không cần nhánh if/else riêng ở dưới.
        const effectiveHeight = scale * size.y;
        templateMeta.set(modelUrl, { scale, groundOffset: -box.min.y * scale, effectiveHeight });
      }

      let justAttachedGroup: THREE.Group | null = null;
      for (const ch of characters) {
        const modelUrl = ch.modelUrl ?? "/models/man.glb";
        const template = templates.get(modelUrl);
        if (!template) continue; // đúng model này lỗi/không tải được — bỏ qua riêng người này, không chặn cả cảnh
        const meta = templateMeta.get(modelUrl)!;
        const group = new THREE.Group();
        group.userData.isCharacterMannequin = true;
        group.userData.characterUrl = ch.url; // dùng để tra lại đúng nhân vật khi bấm chọn
        // SỬA (phản hồi thật user: "kiểm tra độ bắt chuột các đồ vật trong lưới 3D không tốt" — lỗi thật
        // phát hiện lúc test "Place on object": phải bấm trúng gần như 1 điểm pixel chính giữa cái bàn mới
        // chọn được, bấm lệch vài chục pixel đã trượt) — gắn cờ rawScale (đồ vật Props, KHÔNG phải nhân
        // vật người) để pickMannequinAt biết loại nào, xem ghi chú ở đó.
        group.userData.rawScale = ch.rawScale ?? false;
        // SỬA (phản hồi thật user: "khi nhấn vào Original chưa được" — xem ghi chú đầy đủ ở
        // PositionedCharacter.pathFacing) — seed LẠI từ state cha mỗi lần dựng group mới, nếu không
        // pathFacing vừa set qua setPathFacing() sẽ mất sạch ngay lần dựng lại kế tiếp (gần như mọi
        // tương tác đều kích hoạt dựng lại, xem đầu effect này).
        group.userData.pathFacing = ch.pathFacing ?? "path";
        // SỬA (phản hồi thật user: "Original nhân vật không trả về ban đầu") — seed lại snapshot này y hệt
        // pathFacing ở trên, cùng lý do (sống sót qua mọi lần dựng lại) — undefined nếu chưa từng chụp
        // (chưa gán làm đích path lần nào), đúng ý nghĩa "chưa có gì để trả về".
        group.userData.preFacingRotationY = ch.preFacingRotationY;
        // SỬA (phản hồi thật user: "gắn cố định lên path") — seed lại y hệt pathFacing ở trên, cùng lý do.
        group.userData.pathLocked = ch.pathLocked ?? true;
        // SỬA (phản hồi thật user, gửi ảnh mẫu panel thông số nhân vật kiểu TopView: "Transform > Scale")
        // — tỉ lệ co giãn riêng của NGƯỜI DÙNG đặt (xem PositionedCharacter.scaleX/Y/Z), áp lên group CHA
        // — độc lập hoàn toàn với meta.scale (chuẩn hoá chiều cao GIỮA các model .glb khác nhau, áp lên
        // `model` con bên dưới) nên 2 lớp scale không chồng chéo ý nghĩa, mặc định (1,1,1) = không đổi gì
        // so với hành vi cũ.
        const scaleX = ch.scaleX ?? 1;
        const scaleY = ch.scaleY ?? 1;
        const scaleZ = ch.scaleZ ?? 1;
        group.scale.set(scaleX, scaleY, scaleZ);
        // SỬA (phản hồi thật user: "cho vector di chuyển này lên ngang hông của người") — lưu lại offset
        // chiều cao thật (world unit, không phải tỉ lệ) để handlePointerDown/effect này đặt gizmoHandle
        // đúng ngang hông, xem khai báo HIP_HEIGHT_FRACTION.
        // SỬA LẦN 2 (cùng lý do scale ở trên) — nhân thêm scaleY: nhân vật co giãn theo chiều cao thì
        // điểm hông/tay cầm phải theo đúng tỉ lệ mới, không còn "lệch ngang hông" khi đã scale.
        group.userData.hipOffsetY = meta.effectiveHeight * HIP_HEIGHT_FRACTION * scaleY;
        // SỬA (tay cầm dịch chuyển tách khỏi khối cầu, xem HANDLE_HEIGHT_FRACTION) — lưu thêm offset
        // riêng cho tay cầm, thấp hơn hẳn hông, chỉ vừa đủ cao hơn mặt sàn để tránh z-fighting.
        group.userData.handleOffsetY = meta.effectiveHeight * HANDLE_HEIGHT_FRACTION * scaleY;
        const model = cloneSkeleton(template.scene) as THREE.Group;
        model.scale.setScalar(meta.scale);
        // SỬA (cùng lý do scale ở trên) — groundOffset tính sẵn cho scale gốc (group.scale=1); group CHA
        // giờ có thể co giãn theo scaleY, Three.js tự nhân local position của `model` (con) với scale của
        // group (cha) khi render — chia ngược trước cho scaleY để sau khi nhân lại đúng y hệt groundOffset
        // gốc trong world space, chân luôn chạm sàn dù co giãn cỡ nào.
        model.position.y = scaleY !== 0 ? meta.groundOffset / scaleY : meta.groundOffset;
        group.add(model);
        // SỬA (phản hồi thật user: "mình muốn có bóng nhân vật trên 3D thì phải làm đèn đúng không" —
        // "có") — bật đổ bóng (castShadow) cho mọi mesh của nhân vật, để dirLight.castShadow (bật ở effect
        // dựng renderer/scene phía trên) có vật thể để đổ bóng xuống shadowCatcher (sàn nhận bóng riêng).
        // receiveShadow=true thêm để nhân vật tự nhận bóng từ chính mình (vd tay che lên thân), không bắt
        // buộc nhưng rẻ ở quy mô vài nhân vật.
        model.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
          }
        });

        // SỬA (phản hồi thật user: "kéo tay nhân vật tới 1 toạ độ, cánh tay tự uốn theo") — dựng 2 chuỗi
        // IK (trái/phải) cho ĐÚNG bản sao skeleton này — null nếu model này không có đúng tên khớp tay
        // mong đợi (vd Props/đồ vật dùng rawScale, hoặc model khác không chung bộ khung xương man.glb) —
        // bỏ qua lặng lẽ, không chặn dựng các nhân vật khác.
        let skinnedMesh: THREE.SkinnedMesh | null = null;
        model.traverse((child) => {
          if (!skinnedMesh && (child as THREE.SkinnedMesh).isSkinnedMesh) skinnedMesh = child as THREE.SkinnedMesh;
        });
        if (skinnedMesh) {
          const mesh: THREE.SkinnedMesh = skinnedMesh;
          const leftArm = buildLimbIK(mesh, group, "arm", "L");
          const rightArm = buildLimbIK(mesh, group, "arm", "R");
          // SỬA (phản hồi thật user: "tiếp tục làm khớp chân") — dựng thêm 2 chuỗi IK chân (háng/đầu gối/
          // cổ chân) y hệt cách đã làm cho tay — xem buildLimbIK. Chỉ đăng ký vào characterIKRef khi CẢ 4
          // chuỗi (2 tay + 2 chân) đều dựng được, xem ghi chú đầy đủ ở khai báo characterIKRef.
          const leftLeg = buildLimbIK(mesh, group, "leg", "L");
          const rightLeg = buildLimbIK(mesh, group, "leg", "R");
          // SỬA (phản hồi thật user: "làm thêm khớp ngón tay") — dựng NGAY ở đây, TRƯỚC khối applyPoseBones
          // bên dưới — buildFingerRig chụp bindQuat = quaternion HIỆN TẠI của từng đốt, phải chụp lúc
          // skeleton còn nguyên bind-pose gốc (vừa clone xong), nếu chụp SAU applyPoseBones sẽ chụp nhầm
          // dáng nắm tay cũ làm "bind pose mới", khiến setHandGrip(amount=0) sau này không trả về đúng bàn
          // tay xoè nữa.
          const {
            segments: fingerLeft,
            flexionAxis: fingerFlexionAxisLeft,
            thumbAxis: thumbAxisLeft,
            lateralAxis: lateralAxisLeft,
          } = buildFingerRig(mesh, "L");
          const {
            segments: fingerRight,
            flexionAxis: fingerFlexionAxisRight,
            thumbAxis: thumbAxisRight,
            lateralAxis: lateralAxisRight,
          } = buildFingerRig(mesh, "R");
          // SỬA (phản hồi thật user: "làm tiếp khớp hông và khớp cổ") — dựng NGAY ở đây, CÙNG LÚC với finger
          // rig và vì LÝ DO GIỐNG HỆT: phải chụp bindQuat lúc skeleton còn nguyên bind-pose gốc (trước khi
          // applyPoseBones khôi phục dáng cũ chạy ở dưới), nếu không rootRelativeBindQuat sẽ chụp nhầm dáng
          // hông/cổ cũ làm "bind pose mới".
          const { hipJoint, neckJoint } = buildBodyJointRig(mesh);
          if (leftArm && rightArm && leftLeg && rightLeg) {
            // Khôi phục dáng ĐANG dang dở (chưa lưu tên) từ TRƯỚC lần dựng lại này (xem
            // oldArmPoseSnapshots ở đầu effect) — tránh "giật về" bind pose mỗi khi characters đổi vì lý
            // do KHÔNG liên quan (vd thêm 1 nhân vật khác, đổi màu áo...). snapshotPoseBones/applyPoseBones
            // đọc theo TÊN bone nên tự động bao gồm cả 4 chuỗi (tay+chân), không cần tách riêng.
            // SỬA (xem ghi chú đầy đủ ở oldHipsSnapshots lúc chụp, đầu effect) — khôi phục LUÔN vị trí +
            // góc xoay xương Hips TRƯỚC khi áp lại oldArmPoseSnapshots bên dưới — thiếu bước này, hông vẫn
            // ở độ cao bind-pose (đứng) trong khi tay/chân đã xoay theo dáng Ngồi/IK, nhìn như nhấc bổng.
            const oldHips = oldHipsSnapshots.get(ch.url);
            if (oldHips) {
              const hips = mesh.skeleton.bones.find((b) => HIPS_BONE_NAMES.includes(b.name));
              if (hips) {
                hips.position.copy(oldHips.position);
                hips.quaternion.copy(oldHips.quaternion);
              }
            }
            const oldSnap = oldArmPoseSnapshots.get(ch.url);
            if (oldSnap) {
              applyPoseBones(mesh, oldSnap);
              // Sau khi áp lại góc xoay khớp, khớp cuối (bàn tay/bàn chân) đã ở vị trí MỚI (khác bind
              // pose) — phải dịch lại CẢ targetDummy lẫn handleMesh về ĐÚNG vị trí mới đó, nếu không lần
              // kéo tiếp theo sẽ "giật" từ vị trí bind-pose cũ thay vì tiếp tục đúng từ dáng vừa khôi phục.
              group.updateMatrixWorld(true);
              for (const limb of [leftArm, rightArm, leftLeg, rightLeg]) {
                const palmWorldPos = limb.effectorBone.getWorldPosition(new THREE.Vector3());
                const localPos = group.worldToLocal(palmWorldPos.clone());
                limb.targetDummy.position.copy(localPos);
                limb.targetDummy.updateMatrixWorld(true);
                limb.handleMesh.position.copy(localPos);
                // SỬA (thêm pole target) — khớp giữa (khuỷu/đầu gối) vừa khôi phục có thể bẻ khác hẳn bind
                // pose, phải dịch lại poleDummy về ĐÚNG hướng HIỆN TẠI (zero-twist, xem
                // computeDefaultPoleLocalPos) — nếu không, lần kéo/giải IK tiếp theo sẽ đột ngột "vặn"
                // khớp gốc theo poleDummy cũ (còn neo theo hướng bind pose thẳng), giật dáng vừa khôi phục
                // sai lệch ngay lập tức.
                const poleLocalPos = computeDefaultPoleLocalPos(group, limb.linkBones[0]);
                limb.poleDummy.position.copy(poleLocalPos);
                limb.poleDummy.updateMatrixWorld(true);
                limb.poleHandleMesh.position.copy(poleLocalPos);
              }
            }
            characterIKRef.current.set(ch.url, {
              mesh,
              left: leftArm,
              right: rightArm,
              legLeft: leftLeg,
              legRight: rightLeg,
              fingerLeft,
              fingerRight,
              fingerFlexionAxisLeft,
              fingerFlexionAxisRight,
              thumbAxisLeft,
              thumbAxisRight,
              lateralAxisLeft,
              lateralAxisRight,
              hipJoint,
              neckJoint,
            });
            // SỬA (phản hồi thật user: "cho các nút chỉnh gắn luôn ở các khớp, không cho di chuyển" rồi
            // ngay sau đó "nút khuỷu tay và đầu gối không chỉnh được" — 2 yêu cầu liên tiếp mâu thuẫn nhau:
            // thử bỏ hẳn khả năng kéo quả cầu pole (coi "gắn luôn, không di chuyển" = không kéo được nữa)
            // nhưng user phản hồi ngay là KHÔNG đúng ý — hoá ra ý gốc chỉ là "mặc định đứng đúng tại khớp,
            // không tự trôi lung tung" (đã sửa từ trước, xem computeDefaultPoleLocalPos offset=0), không
            // phải "khoá cứng không cho kéo nữa". Trả lại pole vào danh sách pickIKHandleAt — kéo được như
            // cũ để đổi hướng bẻ khuỷu/gối, mặc định vẫn luôn đứng đúng tại khớp (zero-twist) như đã sửa.
            ikHandleMeshesRef.current.push(
              leftArm.handleMesh,
              rightArm.handleMesh,
              leftArm.poleHandleMesh,
              rightArm.poleHandleMesh,
              leftLeg.handleMesh,
              rightLeg.handleMesh,
              leftLeg.poleHandleMesh,
              rightLeg.poleHandleMesh
            );
          }
        }

        // SỬA (phản hồi thật user: "xây dựng tính năng Motions") — model .glb nào có sẵn animation clip
        // (xem loadManModel/template.animations — hiện chỉ xbot-male.glb/xbot-female.glb sau khi gắn thêm
        // Idle/Walking/Running/Waving/Sitting Idle qua Mixamo+Blender) thì tạo 1 AnimationMixer RIÊNG cho
        // CHÍNH bản sao `model` này (không dùng chung mixer với template gốc hay bản sao khác — mỗi nhân
        // vật phải tự chạy animation độc lập, nếu không 2 "Nam" cùng lúc sẽ ĐỒNG BỘ y hệt cử động nhau dù
        // đang muốn 2 động tác khác nhau). Lưu vào motionMixersRef theo url nhân vật để
        // setCharacterMotion()/loop() tìm lại đúng — xoá entry cũ (nếu dựng lại nhân vật này) để không rò
        // rỉ mixer cũ trỏ vào model đã bị gỡ khỏi scene.
        const oldMixerEntry = motionMixersRef.current.get(ch.url);
        if (oldMixerEntry) oldMixerEntry.mixer.stopAllAction();
        if (template.animations.length > 0) {
          // SỬA (phản hồi thật user: Mirror thật — tải thêm bản lật trái-phải từ Mixamo, gộp CHUNG 1 file
          // .glb với clip thường, đặt tên hậu tố " Mirror" để phân biệt, xem merge_mixamo_anims.py) — tách
          // 2 nhóm NGAY TỪ LÚC nạp model, động tác thường ("Walking") tra clipName trực tiếp, bản lật tra
          // CÙNG tên đó trong mirrorClips (đã bỏ hậu tố) — panel Motions chỉ cần biết TÊN GỐC, không cần
          // quan tâm Mirror lưu dưới dạng clip riêng.
          const normalClips = template.animations.filter((c) => !c.name.endsWith(" Mirror"));
          const mirrorClips = template.animations
            .filter((c) => c.name.endsWith(" Mirror"))
            .map((c) => {
              const renamed = c.clone();
              renamed.name = c.name.slice(0, -" Mirror".length);
              return renamed;
            });
          motionMixersRef.current.set(ch.url, {
            mixer: new THREE.AnimationMixer(model),
            clips: normalClips,
            mirrorClips: mirrorClips.length > 0 ? mirrorClips : undefined,
            action: null,
            clipName: null,
            paramsKey: null,
            speed: 1,
            trimStart: 0,
            trimEnd: 1,
            mirror: false,
          });
          // SỬA (phản hồi thật user: "nhân vật 1 đang chuyển động mà chọn thêm nhân vật 2 thì nhân vật 1
          // bị ngắt luôn — đúng ra phải không ảnh hưởng") — ROOT CAUSE: effect này dựng lại TOÀN BỘ
          // mannequin (kể cả những nhân vật KHÔNG đổi gì) mỗi khi mảng `characters` thay đổi (vd vừa thêm
          // 1 nhân vật MỚI) — mixer/action MỚI tạo ở trên luôn action=null, nhân vật đang phát động tác
          // rơi thẳng về bind pose đứng yên, trông như bị "ngắt". Nếu ĐÚNG nhân vật này (ch.url) TRƯỚC ĐÓ
          // đang có action (oldMixerEntry.clipName khác null) thì gọi lại NGAY setCharacterMotion với
          // ĐÚNG tham số cũ (speed/trim/mirror) để tiếp tục đúng động tác đang phát trên mixer MỚI —
          // khách sẽ không thấy gián đoạn (chỉ lệch đúng 1 khung hình, không nhận ra bằng mắt thường).
          if (oldMixerEntry?.clipName) {
            setCharacterMotion(ch.url, oldMixerEntry.clipName, {
              speed: oldMixerEntry.speed,
              trimStart: oldMixerEntry.trimStart,
              trimEnd: oldMixerEntry.trimEnd,
              mirror: oldMixerEntry.mirror,
            });
            // Khôi phục luôn ĐÚNG thời điểm (frame) đang phát dở của action CŨ lên action MỚI — nếu không
            // động tác sẽ "giật lùi" về đầu clip (frame 0) mỗi lần dựng lại, dù không còn đứng khựng hẳn
            // nữa (đã khớp lại action ở trên) — rất dễ nhận ra với clip dài như "Đi bộ"/"Chạy".
            const restoredAction = motionMixersRef.current.get(ch.url)?.action;
            if (restoredAction && oldMixerEntry.action) {
              restoredAction.time = oldMixerEntry.action.time;
              // SỬA (phản hồi thật user, gửi video quay màn hình: "khi kéo nhân vật đang trong tư thế
              // ngồi bị nhảy lên rồi lại hạ xuống" — làm rõ lại: KHÔNG phải đổi hẳn sang dáng đứng, mà
              // TOÀN BỘ cơ thể bật lên cao rồi hạ xuống đúng vị trí, đúng lúc THẢ CHUỘT sau khi kéo —
              // setCharacterMotion ở trên (restart action CŨ trên mixer MỚI, vì mixer MỚI = action=null,
              // không phải "sameAction") đi vào nhánh fadeIn(0.2): suốt 0.2 giây đó, action mới chỉ có
              // weight tăng dần 0->1 — three.js AnimationMixer, khi TỔNG weight 1 khớp < 1, tự ĐIỀN phần
              // thiếu bằng giá trị BIND POSE gốc (tư thế đứng mặc định) — trộn lẫn dáng ngồi (đã seek đúng
              // frame) với dáng đứng theo đúng tỉ lệ weight đang tăng dần, đúng hiệu ứng "nảy lên rồi hạ
              // xuống" quan sát được. Hủy NGAY lịch fade (stopFading) rồi set thẳng weight=1 — đây là
              // KHÔI PHỤC lại ĐÚNG động tác đang phát dở (không phải chuyển sang 1 động tác mới cần
              // crossfade mượt), nên phải tiếp tục ở TRỌNG SỐ ĐẦY ĐỦ ngay lập tức, không cần/không nên
              // fade lại từ đầu.
              restoredAction.stopFading();
              restoredAction.setEffectiveWeight(1);
            }
          }
        } else {
          motionMixersRef.current.delete(ch.url);
        }

        // SỬA (phản hồi thật user: "bỏ hình tròn chứ đâu phải bỏ vòng tròn" — chấm tròn màu dưới chân
        // từng nhân vật gây nhầm lẫn với tay cầm xoay tự vẽ, xem buildRotateRingHandle) — bỏ hẳn, không
        // còn chấm tròn màu nào dưới chân nhân vật nữa.
        // SỬA (phản hồi thật user, panel thông số nhân vật: "làm luôn Material" — thêm màu tint (nhân màu
        // đè lên TOÀN BỘ vật liệu model, giữ nguyên hoạ tiết/texture gốc, chỉ ngả màu theo tintColor chọn,
        // giống kiểu "đổi màu đội" trong game chứ không phải đổi hẳn chất liệu/texture thật — hệ thống
        // chưa có kho texture/PBR để làm material editor đầy đủ) — mặc định #ffffff (không đổi gì, giữ
        // nguyên màu da/trang phục gốc từ file .glb, KHỚP hành vi cũ). SkeletonUtils.clone chỉ nhân bản
        // hình học/khung xương, VẬT LIỆU (material) vẫn CHUNG THAM CHIẾU với template gốc + mọi bản sao
        // khác dùng chung model — phải tự CLONE riêng material cho bản sao này trước khi đổi màu, nếu
        // không sẽ tô màu luôn mọi nhân vật khác đang dùng chung model (vd 2 "Nam" cùng lúc).
        if (ch.tintColor && ch.tintColor.toLowerCase() !== "#ffffff") {
          const tint = new THREE.Color(ch.tintColor);
          model.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!mesh.isMesh) return;
            const applyTint = (mat: THREE.Material) => {
              const cloned = mat.clone();
              const colored = cloned as THREE.Material & { color?: THREE.Color };
              if (colored.color) colored.color.multiply(tint);
              return cloned;
            };
            mesh.material = Array.isArray(mesh.material) ? mesh.material.map(applyTint) : applyTint(mesh.material);
          });
        }

        // SỬA (phản hồi thật user: chấm 2D bay lên trời khi kéo nhân vật ra xa, rồi "chưa sát mặt đất")
        // — worldZ không còn tính tuyến tính theo ch.y nữa, dùng y2DToDepthResolved (ưu tiên bảng hiệu
        // chuẩn thật từ depth map + ground mask, rơi về công thức horizonY khi thiếu dữ liệu).
        // SỬA (phản hồi thật user, gửi ảnh Thanh niên_1 lệch khỏi path — xem ghi chú đầy đủ ở
        // PositionedCharacter.pathWorldX/pathWorldZ) — ưu tiên dùng world X/Z TUYỆT ĐỐI đã lưu (nếu có,
        // chỉ có khi nhân vật đang bị 1 path gán làm đích), KHÔNG suy ngược qua x2D/y2D nữa — path không
        // khoá biên như nhân vật nên công thức x2D/y2D cũ (vốn CLAMP [0,1]) làm MẤT thông tin vị trí thật
        // khi path bị kéo ra ngoài phạm vi lưới chuẩn, khiến nhân vật "giật" sai chỗ mỗi lần effect này
        // chạy lại (vd thêm/xoá nhân vật khác trong cảnh).
        const worldX = ch.pathWorldX ?? (ch.x - 0.5) * SPREAD_X;
        const worldZ = ch.pathWorldZ ?? -y2DToDepthResolved(ch.y, groundCalib, horizonY, SPREAD_Z);
        // SỬA (phản hồi thật user: "không có chiều lên xuống à") — group.position.y giờ đọc từ
        // ch.elevationY (đã lưu lại qua onCharacterElevate), mặc định 0 (đứng ngay trên sàn) nếu chưa
        // từng kéo trục Y.
        group.position.set(worldX, ch.elevationY ?? 0, worldZ);
        // SỬA (phản hồi thật user: xoay nhân vật qua gizmo xong bị mất góc xoay mỗi khi dựng lại
        // mannequin) — áp lại góc xoay đã lưu (nếu có), giữ nguyên hướng đứng giữa các lần dựng lại. SỬA
        // (phản hồi thật user, gửi ảnh mẫu "Edit Pose": thêm trục X "nằm ngửa" + Z "nằm nghiêng") — áp
        // lại cả 3 trục, không chỉ Y.
        group.rotation.set(ch.rotationX ?? 0, ch.rotationY ?? 0, ch.rotationZ ?? 0);
        sc.add(group);
        if (ch.url === attachedCharacterUrlRef.current) {
          justAttachedGroup = group;
          reportTransform(group, ch.url);
        }

        // SỬA (phản hồi thật user, gửi ảnh mẫu panel thông số nhân vật: toggle "Show label") — nhãn tên
        // nổi phía trên đầu, LUÔN đứng thẳng quay mặt camera (Sprite tự làm điều này) — đặt THẲNG vào
        // scene (không phải con của group) và tính world position TRỰC TIẾP từ group.position (không xoay
        // theo group.rotation) để nhãn luôn lơ lửng phía trên nhân vật trong world-space thật, không bị
        // "chạy" sang bên cạnh khi nhân vật nằm ngửa/nghiêng — khác với offset hông/tay cầm (cố tình xoay
        // theo thân người, xem ghi chú ở attachTranslateHandle). Mặc định hiện (showLabel !== false).
        if (ch.showLabel !== false) {
          const labelCanvas = document.createElement("canvas");
          labelCanvas.width = 256;
          labelCanvas.height = 64;
          const lctx = labelCanvas.getContext("2d")!;
          lctx.fillStyle = "rgba(24, 24, 27, 0.75)";
          lctx.beginPath();
          lctx.roundRect(4, 12, 248, 40, 12);
          lctx.fill();
          lctx.fillStyle = "#ffffff";
          lctx.font = "bold 26px sans-serif";
          lctx.textAlign = "center";
          lctx.textBaseline = "middle";
          lctx.fillText(ch.name, 128, 33, 232);
          const labelTexture = new THREE.CanvasTexture(labelCanvas);
          const labelSprite = new THREE.Sprite(
            new THREE.SpriteMaterial({ map: labelTexture, depthTest: false, transparent: true })
          );
          labelSprite.position.set(worldX, (ch.elevationY ?? 0) + meta.effectiveHeight * scaleY + 0.18, worldZ);
          // SỬA (phản hồi thật user: "tên nhân vật hiển thị bé thôi, hiện đang to quá") — thu nhỏ còn
          // ~55% (0.9/0.225 -> 0.5/0.125), giữ nguyên tỉ lệ 4:1 khớp canvas 256×64 ở trên (không đổi,
          // chỉ đổi scale hiển thị cuối cùng).
          labelSprite.scale.set(0.5, 0.125, 1);
          labelSprite.renderOrder = 999;
          labelSprite.userData.isCharacterMannequin = true; // dọn cùng lúc với mannequin ở lần dựng lại kế tiếp
          sc.add(labelSprite);
        }
      }

      // THÊM (gắn phụ kiện vào xương — xem ghi chú đầy đủ ở propAttachmentsRef lúc khai báo) — MỌI nhân
      // vật/đồ vật vừa dựng lại xong (kể cả Group của đồ vật đang gắn, vừa bị xoá+tạo mới ở trên) — gắn
      // LẠI ngay bây giờ cho đồ vật nào đang nằm trong propAttachmentsRef, nếu không đồ vật đó sẽ vẫn là
      // con trực tiếp của `sc` (world space), KHÔNG theo đúng tư thế nhân vật nữa.
      sc.updateMatrixWorld(true);
      reapplyPropAttachments();

      // SỬA LẠI (phản hồi thật user: "mũi tên hiện ra rồi biến mất, không di chuyển được") — bản DEBUG
      // trước đây gỡ gizmo HOÀN TOÀN mỗi khi effect này chạy, mà `characters` là mảng MỚI (object mới)
      // mỗi lần component cha re-render (do `.map()` tạo lại), nên effect này chạy lại rất thường xuyên,
      // kể cả ngay sau khi khách vừa bấm CHỌN nhân vật (trước khi kịp kéo) — gỡ luôn gizmo vừa gắn, trông
      // như "hiện ra rồi biến mất". Đã xác nhận KHÔNG phải nguyên nhân gây lỗi "vị trí 2D bị ghi đè" ở
      // thời điểm debug trước, nên giờ khôi phục đúng hành vi mong muốn: nếu đang có nhân vật được chọn
      // (attachedCharacterUrlRef) và nhân vật đó vẫn còn trong danh sách, GẮN LẠI gizmo vào group MỚI
      // vừa dựng (group cũ đã bị xoá nên object cũ trong transformControls.object không còn hợp lệ) —
      // chỉ detach khi nhân vật đó không còn (bị xoá khỏi scene).
      if (justAttachedGroup) {
        // SỬA (phản hồi thật user: "mũi tên này hiện ngay cùng nhân vật...không cần qua nút xoay nữa" —
        // group CŨ (đang gắn tay cầm) đã bị xoá, group MỚI vừa dựng lại cần gắn lại CẢ 2 tay cầm (dịch
        // chuyển + xoay) vào group mới, luôn hiện cùng lúc.
        attachedGroupRef.current = justAttachedGroup;
        attachGizmos(justAttachedGroup);
        showRotateRingsFor();
      } else {
        attachedGroupRef.current = null;
        const tc = transformControlsRef.current;
        tc?.detach();
        if (tc) tc.getHelper().visible = false;
        hideRotateRings();
        attachedCharacterUrlRef.current = null;
        onCharacterSelect?.(null);
      }

      forceRerender((n) => n + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [characters, horizonY, groundCalib, characterHeightUnits]);

  // SỬA (phản hồi thật user: muốn kiểm chứng điểm 2D nào ứng điểm nào trong 3D, không cần gắn nhân vật
  // thật) — chấm đỏ đánh số, dùng ĐÚNG công thức world-mapping như mannequin thật ở trên (SPREAD_X/Z=5,
  // cùng 1 hệ toạ độ) để chấm luôn khớp đúng, không lệch so với nhân vật thật nếu có.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.children.filter((c) => c.userData.isTestMarker).forEach((c) => scene.remove(c));

    const SPREAD_X = 5;
    const SPREAD_Z = 5;
    testPoints.forEach((p, i) => {
      const worldX = (p.x - 0.5) * SPREAD_X;
      const worldZ = -y2DToDepthResolved(p.y, groundCalib, horizonY, SPREAD_Z);

      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 16), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
      dot.position.set(worldX, 0.12, worldZ);
      dot.userData.isTestMarker = true;
      scene.add(dot);

      // Nhãn số — vẽ lên canvas 2D rồi dùng làm texture cho Sprite (luôn quay mặt về camera, đọc được
      // dù xoay góc nhìn nào), đặt lơ lửng phía trên chấm đỏ.
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#ef4444";
      ctx.beginPath();
      ctx.arc(32, 32, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 32px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), 32, 34);
      const texture = new THREE.CanvasTexture(canvas);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
      sprite.position.set(worldX, 0.55, worldZ);
      sprite.scale.set(0.4, 0.4, 1);
      sprite.renderOrder = 999;
      sprite.userData.isTestMarker = true;
      scene.add(sprite);
    });
    forceRerender((n) => n + 1);
  }, [testPoints, horizonY, groundCalib]);

  // Dựng sàn phẳng (worldY luôn = 0) từ bảng hiệu chuẩn thật (groundCalib) khi có, hoặc công thức
  // horizonY đơn giản khi chưa có — ĐÚNG 1 nguồn duy nhất, cùng hàm y2DToDepthResolved mà vị trí nhân vật
  // đang dùng (xem SỬA ở buildFlatGroundGeometry phía trên). Trước đây effect này chỉ chạy 1 lần lúc mount
  // (deps []), dùng công thức tuyến tính cứng — giờ phải chạy lại mỗi khi groundCalib/horizonY đổi (ảnh
  // vừa dựng khối 3D xong, hoặc đổi sang ảnh khác) để sàn luôn khớp đúng vị trí nhân vật.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.children.filter((c) => c.userData.isLocationBlock).forEach((c) => scene.remove(c));
    const flatGeo = buildFlatGroundGeometry(24, 20, groundCalib, horizonY, 5);
    // SỬA (phản hồi thật user, nền sáng: "màu bị lóa" — ĐÚNG hệt lỗi đã gặp + đã fix 1 lần trước cho lớp
    // phủ ảnh đất SAM (xem ghi chú "mảng tam giác trắng chói mắt" ở effect groundMaskUrl ngay dưới đây):
    // MeshStandardMaterial có TÍNH ÁNH SÁNG — các hàng lưới xa/gần giãn KHÔNG ĐỀU (theo đúng công thức
    // phối cảnh phi tuyến tính y2DToDepthResolved), tam giác dốc/hẹp bắt sáng trực tiếp không đều tạo
    // vệt sáng-tối xen kẽ như gai nhọn — trên nền TỐI (trước đây) không rõ, nhưng trên nền SÁNG gần
    // trắng (0xe8e8e8) càng bị đẩy tới mức cháy sáng trắng loá hẳn. Đổi sang MeshBasicMaterial (KHÔNG
    // tính ánh sáng, vẽ đúng màu/vertexColors thật, không phụ thuộc góc pháp tuyến/đèn) — loại bỏ hẳn
    // khả năng cháy sáng, đúng y hệt hướng fix đã dùng cho lớp phủ SAM.
    const flatSolid = new THREE.Mesh(
      flatGeo,
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })
    );
    flatSolid.userData.isLocationBlock = true;
    scene.add(flatSolid);
    // SỬA (phản hồi thật user, 4 lượt liên tiếp: "kẻ lưới lên thảm 3D" -> "cho không gian lưới to ra" ->
    // "kẻ lưới ô vuông bỏ lưới chéo đi" -> "để nhân vật hiển thị đúng tâm thì phải cho 2 lưới ngang dọc
    // tại tâm, từ đó mới phát triển lưới ra") — buildGridLines() giờ dựng thẳng trong world space, xuất
    // phát từ ĐÚNG tâm thảm centerZ=-2.5 (khớp world Z nơi nhân vật mặc định đứng — xem addCharacter() ở
    // ThreeDBuilderClient.tsx, x=0.5,y=0.75) rồi lan đều ra 2 bên theo step=0.625, đảm bảo luôn có 1
    // đường dọc tại X=0 và 1 đường ngang tại Z=-2.5 cắt nhau đúng tâm. Nâng lên y=0.006 (dưới lớp phủ ảnh
    // đất groundTexture ở y=0.01) để không z-fighting với flatSolid.
    const gridLines = buildGridLines(2.5, -2.5, 5, 0.625);
    gridLines.position.y = 0.006;
    gridLines.userData.isLocationBlock = true;
    scene.add(gridLines);
    const flatOutline = buildEdgeOutline(flatGeo.getAttribute("position").array as Float32Array, 24, 20);
    flatOutline.userData.isLocationBlock = true;
    scene.add(flatOutline);
    // SỬA (phản hồi thật user: "mình muốn có bóng nhân vật trên 3D thì phải làm đèn đúng không" — "có")
    // — sàn chính (flatSolid) CỐ Ý dùng MeshBasicMaterial (unlit) để tránh lỗi "sáng chỗ tối" đã sửa
    // trước đây — vật liệu unlit KHÔNG nhận bóng được dù bật shadowMap. Thay vì đổi lại sàn chính (sẽ
    // tái phát lỗi cũ), thêm 1 mặt phẳng RIÊNG, cùng hình dạng phối cảnh (dùng chung flatGeo), đặt NGAY
    // TRÊN mọi lớp khác (y=0.014, trên groundTexture y=0.01) với ShadowMaterial — vật liệu ĐẶC BIỆT của
    // Three.js chỉ vẽ phần có bóng đổ lên (mờ đen), trong suốt hoàn toàn ở chỗ không có bóng — không góp
    // phần gây lệch sáng/tối như MeshStandardMaterial đã gặp lỗi trước.
    // SỬA (test thật trên trình duyệt: opacity 0.35 ban đầu gần như vô hình trên nền sàn tối #1f2937 —
    // tăng lên 0.45, đủ rõ để thấy bóng đổ mà không quá gắt/giả tạo).
    const shadowCatcher = new THREE.Mesh(flatGeo.clone(), new THREE.ShadowMaterial({ opacity: 0.45 }));
    shadowCatcher.position.y = 0.014;
    shadowCatcher.receiveShadow = true;
    shadowCatcher.userData.isLocationBlock = true;
    scene.add(shadowCatcher);
    forceRerender((n) => n + 1);
  }, [groundCalib, horizonY]);

  // Phủ ảnh đất thật (groundMaskUrl, đã được SAM-3 cắt theo đúng vùng đất) lên trên mặt sàn xám -- yêu cầu
  // thật user ban đầu: "trải lên trên thảm 3D". SỬA (phản hồi thật user mới nhất: "cho khối lưới 3D thành
  // màu xám không có hiệu ứng làm lóa mắt") -- sau khi sửa 1 lỗi hiển thị (bóng cây mờ lem nhem) thì PHÁT
  // SINH lỗi khác trên 1 ảnh khác (mảng tam giác trắng chói mắt rải rác, do mask SAM-3 của ảnh đó có nhiều
  // vùng "đất" nhỏ lẻ/nhiễu rải rác thay vì 1 khối liền) -- quyết định TẮT HẲN tính năng phủ texture này
  // (quay lại đúng sàn xám đơn giản + lớp sương, vốn ổn định không lỗi), vì độ ổn định quan trọng hơn hiệu
  // ứng trực quan phụ này. Giữ nguyên code bên dưới (không xoá) để bật lại dễ dàng nếu cần.
  // SỬA (phản hồi thật user: "em phải giữ sam lại, đằng này em đã xóa nó đi") -- bật lại, giữ texture.
  const ENABLE_GROUND_TEXTURE_OVERLAY = true;
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.children.filter((c) => c.userData.isGroundTexture).forEach((c) => scene.remove(c));
    if (!groundMaskUrl || !ENABLE_GROUND_TEXTURE_OVERLAY) return;
    let cancelled = false;
    const loader = new THREE.TextureLoader();
    loader.load(groundMaskUrl, (texture) => {
      if (cancelled) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      // SỬA (phản hồi thật user: "ảnh SAM nhòe") — sàn nhìn CHÉO XUỐNG (góc nhìn gần như song song mặt
      // sàn), đúng trường hợp dễ bị nhoè nhất với texture 3D (mipmap lọc đều mọi hướng dù 1 trục trong
      // ảnh bị nén mạnh hơn trục kia theo góc nhìn) — bật anisotropic filtering (lọc có hướng) theo đúng
      // mức tối đa GPU hỗ trợ để giữ nét khi nhìn chéo, thay vì mặc định blur đều.
      texture.anisotropy = rendererRef.current?.capabilities.getMaxAnisotropy() ?? 1;
      // SỬA (phản hồi thật user: "cho nét hơn được không") — tắt hẳn mipmap (texture.generateMipmaps),
      // bắt GPU luôn lấy mẫu ở ĐÚNG độ phân giải gốc của ảnh SAM-3 thay vì tự chọn mipmap level thấp hơn
      // (vốn luôn mờ hơn gốc, dù có anisotropy). Chấp nhận đánh đổi: có thể hơi lấm tấm (aliasing/shimmer)
      // khi nhìn từ rất xa -- nhưng đây là khung xem trước tĩnh, không phải cảnh động, nét > mượt.
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      const mesh = new THREE.Mesh(
        // nearColor = trắng (1,1,1) -- nhân với texture không đổi màu ảnh thật gần camera, chỉ pha dần
        // sang màu sương (MIST_COLOR) về phía xa, xem buildFlatGroundGeometry phía trên.
        buildFlatGroundGeometry(24, 20, groundCalib, horizonY, 5, new THREE.Color(0xffffff)),
        // SỬA (phản hồi thật user: mảng tam giác trắng chói mắt rải rác quanh viền vùng texture) — đã đo
        // thật dữ liệu mask (script inspect_mask_alpha.js): alpha SẠCH, chỉ 0 hoặc ~1, không có viền mờ,
        // RGB dưới vùng alpha=0 cũng sạch (0,0,0), không phải dữ liệu rác -- loại trừ nguyên nhân do ảnh
        // mask lỗi. Thực nghiệm xác nhận: TẮT hẳn mesh texture (giữ nguyên sàn xám cùng hình học warp) thì
        // HẾT HẲN tam giác trắng -- vậy lỗi nằm ở cách ÁNH SÁNG tương tác với MeshStandardMaterial trên
        // hình học warp phi tuyến mới (tam giác ở vùng dốc có pháp tuyến nghiêng gắt, bắt sáng trực tiếp
        // từ đèn hướng -> bị cháy sáng trắng cục bộ). Đổi sang MeshBasicMaterial (không tính ánh sáng, vẽ
        // đúng màu texture + vertexColors nhân vào, không phụ thuộc góc pháp tuyến/đèn) -- loại bỏ hẳn khả
        // năng cháy sáng vì ánh sáng, vốn dĩ cũng hợp lý hơn cho 1 lớp phủ ảnh tham chiếu phẳng.
        new THREE.MeshBasicMaterial({
          map: texture,
          vertexColors: true,
          alphaTest: 0.5,
          side: THREE.DoubleSide,
        })
      );
      mesh.position.y = 0.01;
      mesh.userData.isGroundTexture = true;
      scene.add(mesh);
      forceRerender((n) => n + 1);
    });
    return () => {
      cancelled = true;
      scene.children.filter((c) => c.userData.isGroundTexture).forEach((c) => scene.remove(c));
    };
  }, [groundMaskUrl, groundCalib, horizonY]);

  // Tìm đúng mannequin bị bấm trúng (nếu có) bằng raycasting — bấm trúng khoảng trống/địa hình thì
  // KHÔNG làm gì cả (địa hình luôn đứng yên, đúng yêu cầu).
  // SỬA (phản hồi thật user: "nút path có chức năng vẽ trên lưới 3D") — chiếu toạ độ chuột thành 1 điểm
  // THẬT trên mặt sàn (plane Y=0 world, đúng mặt lưới đang hiển thị) qua raycast — KHÁC pickMannequinAt
  // (dò trúng nhân vật, dùng Box3) ở chỗ đây LUÔN trả về 1 điểm (trừ phi tia nhìn song song mặt sàn,
  // intersectPlane trả null), không cần "trúng" vật thể cụ thể nào.
  function pickGroundPointAt(clientX: number, clientY: number): THREE.Vector3 | null {
    const mount = mountRef.current;
    const camera = cameraRef.current;
    if (!mount || !camera) return null;
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(mouse, camera);
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const point = new THREE.Vector3();
    return raycasterRef.current.ray.intersectPlane(groundPlane, point) ? point.clone() : null;
  }
  // Dựng lại TOÀN BỘ hình vẽ path (quả cầu từng điểm + đường nối) từ đầu theo đúng pathPointsRef hiện có
  // — gọi lại mỗi lần thêm 1 điểm mới (xem handlePointerDown) hoặc lúc bắt đầu path mới (togglePathMode).
  // Màu quả cầu: xanh lá = điểm ĐẦU, đỏ = điểm CUỐI, trắng = các điểm giữa — khớp đúng quy ước ảnh mẫu.
  function rebuildPathVisual(id: string) {
    const scene = sceneRef.current;
    const path = pathsRef.current.get(id);
    if (!scene || !path) return;
    if (!path.group) {
      const group = new THREE.Group();
      group.userData.isPathVisual = true;
      group.userData.pathId = id;
      scene.add(group);
      path.group = group;
    }
    const group = path.group;
    for (const child of [...group.children]) {
      group.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }
    const points = path.points;
    // SỬA (phản hồi thật user, gửi ảnh chụp: "cho các chấm này nhỏ thôi" — giảm 0.08 -> 0.045, dễ nhìn
    // gọn hơn, khớp ảnh mẫu (chấm nhỏ, không che khuất đường nối). Thêm 1 hitbox VÔ HÌNH lớn hơn đi kèm
    // mỗi chấm (0.16, cùng kỹ thuật hitbox đã dùng cho scale/move-mid handle) để vẫn dễ bấm trúng — đây
    // chính là cơ sở cho "sau khi save muốn chỉnh sửa, nhấp chuột vào kéo di chuyển" (xem pickPathPointAt).
    // SỬA (phản hồi thật user, gửi ảnh chụp: "cho các dấu chấm và mũi tên nhỏ thêm nữa") — giảm tiếp
    // 0.045 -> 0.028, giữ NGUYÊN hitbox 0.16 (vùng bắm vẫn dễ trúng dù chấm nhìn thấy nhỏ hơn).
    // SỬA (phản hồi thật user: "bắt chuột và di chuyển khó" — đo thực tế bằng cách chiếu toạ độ: hitbox
    // 0.16 world-unit chỉ tương đương ~6-8px màn hình ở mức zoom thường dùng, quá nhỏ so với độ chính xác
    // chuột thật — tăng lên 0.4 (~2.5 lần), rộng rãi hơn nhiều mà vẫn không lớn tới mức đè lên điểm kế
    // bên trên 1 path ngắn thông thường.
    // SỬA (phản hồi thật user: "giảm độ bắt chuột của tay di chuyển xuống" — 0.4 hoá ra lại QUÁ rộng,
    // dễ chọn nhầm path khi chỉ định bấm chỗ khác gần đó — hạ về mức trung gian 0.22 (~14px màn hình ở
    // mức zoom thường dùng), vẫn rộng hơn hẳn bản gốc 0.16 nhưng không còn quá nhạy như 0.4.
    // SỬA (phản hồi thật user: "tăng lên 1 tý" — 0.22 hơi hẹp, nhích lên 0.28.
    // SỬA (phản hồi thật user: "tăng thêm 1 tý" — nhích tiếp lên 0.33.
    const sphereGeo = new THREE.SphereGeometry(0.028, 16, 16);
    const hitboxGeo = new THREE.SphereGeometry(0.33, 8, 8);
    points.forEach((p, i) => {
      const color = i === 0 ? 0x22c55e : i === points.length - 1 ? 0xef4444 : 0xffffff;
      const sphere = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color, depthTest: false }));
      sphere.position.copy(p);
      sphere.renderOrder = 10;
      sphere.userData.pathPointIndex = i;
      // SỬA (phản hồi thật user: "nhấp vào đường vẽ không sáng lên" — lưu lại màu GỐC của đúng điểm này
      // để updatePathPointHover biết trả về màu nào khi tắt hover (không phải lúc nào cũng cùng 1 màu —
      // điểm đầu xanh lá, cuối đỏ, giữa trắng, khác nhau theo i như trên).
      sphere.userData.baseColor = color;
      group.add(sphere);
      const hitbox = new THREE.Mesh(hitboxGeo, new THREE.MeshBasicMaterial({ visible: false }));
      hitbox.position.copy(p);
      hitbox.userData.pathPointIndex = i;
      group.add(hitbox);
    });
    if (points.length >= 2) {
      // SỬA (phản hồi thật user, gửi ảnh chụp: "khi ta vẽ các điểm mà không thẳng nhau thì đoạn thẳng nối
      // với nhau nó phải có độ cong chứ không phải là các đoạn thẳng nối với nhau") — thay vì nối thẳng
      // từng cặp điểm (BufferGeometry.setFromPoints(points) cũ), dựng 1 đường cong Catmull-Rom ĐI QUA
      // ĐÚNG mọi điểm gốc (các chấm vẫn là điểm điều khiển thật, không đổi cách bấm/kéo chỉnh sửa), rồi
      // lấy mẫu dày (CURVE_SAMPLES_PER_SEGMENT điểm/đoạn) để vẽ thành 1 polyline mượt gần như cong thật.
      // "centripetal" (tham số alpha=0.5 built-in của three.js) tránh hiện tượng đường cong tự cắt/phình ra
      // ngoài quá đà khi 2 điểm liền kề cách nhau không đều — mượt nhưng vẫn bám sát hình dạng khách vẽ.
      const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
      const CURVE_SAMPLES_PER_SEGMENT = 16;
      const curvePoints = curve.getPoints((points.length - 1) * CURVE_SAMPLES_PER_SEGMENT);
      const lineGeo = new THREE.BufferGeometry().setFromPoints(curvePoints);
      const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false }));
      line.renderOrder = 9;
      // SỬA (phản hồi thật user: "nhấp vào bất cứ điểm nào trên đường vừa vẽ") — đánh dấu để
      // pickPathAnywhereAt/highlightWholePath nhận ra đây là đường path (không phải đường nào khác trong
      // scene), và để raycast dễ bắt trúng hơn dù đường mảnh (xem pickPathAnywhereAt, tăng tạm
      // raycaster.params.Line.threshold lúc raycast riêng cho path).
      line.userData.isPathLine = true;
      group.add(line);
      // SỬA (phản hồi thật user: "trên dây mới vẽ có hiện hình mũi tên theo chiều vẽ để biết được mình vẽ
      // từ chiều nào, cho nhân vật di chuyển theo chiều đó" — 1 tam giác phẳng nằm NGANG trên mặt sàn tại
      // giữa mỗi đoạn, xoay mặt theo ĐÚNG tiếp tuyến của đường CONG tại đó (curve.getTangentAt), không còn
      // theo hướng thẳng p0->p1 như bản polyline cũ — khớp đúng hướng nhân vật sẽ rẽ lúc đi theo path cong
      // (xem savePathMode/startPathAnimation, cũng đã đổi sang đi theo curvePoints thay vì points thẳng).
      // SỬA (phản hồi thật user: "cho mũi tên nhỏ thêm nữa") — thu nhỏ tiếp còn ~60% (0.04/0.025/0.032
      // -> 0.024/0.015/0.019), giữ nguyên tỉ lệ hình tam giác.
      const arrowShape = new THREE.Shape();
      arrowShape.moveTo(0, 0.024);
      arrowShape.lineTo(-0.015, -0.019);
      arrowShape.lineTo(0.015, -0.019);
      arrowShape.closePath();
      const arrowGeo = new THREE.ShapeGeometry(arrowShape);
      arrowGeo.rotateX(-Math.PI / 2);
      for (let i = 0; i < points.length - 1; i++) {
        const t = (i + 0.5) / (points.length - 1);
        const pos = curve.getPointAt(t);
        const tangent = curve.getTangentAt(t);
        if (tangent.lengthSq() < 0.0001) continue;
        const arrow = new THREE.Mesh(arrowGeo, new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false, side: THREE.DoubleSide }));
        arrow.position.copy(pos);
        arrow.position.y += 0.005;
        // SỬA (phản hồi thật user: "mũi tên bị sai chiều" — đỉnh tam giác (sau rotateX(-90°)) trỏ về phía
        // -Z cục bộ; cộng thêm rotation.y = atan2(dir.x,dir.z) KHÔNG bù đủ, đỉnh vẫn trỏ NGƯỢC hướng dir
        // thật (đã tính tay bằng ma trận xoay Y: kết quả ra -dir, không phải +dir) — cộng thêm Math.PI để
        // lật đúng chiều, đỉnh giờ trỏ ĐÚNG theo hướng p0 -> p1 (hướng nhân vật sẽ đi khi Save).
        arrow.rotation.y = Math.atan2(tangent.x, tangent.z) + Math.PI;
        arrow.renderOrder = 9;
        arrow.userData.isPathLine = true;
        group.add(arrow);
      }
    }
  }
  // SỬA (phản hồi thật user: "nhấp vào bất cứ điểm nào trên đường vừa vẽ nó cũng sáng lên") — raycast
  // RỘNG hơn pickPathPointAt (chỉ bắt đúng tâm 1 chấm): bắt trúng BẤT KỲ đâu dọc đường (chấm, hitbox, dây
  // nối, mũi tên chỉ hướng) — chỉ cần biết CÓ trúng path hay không (không cần biết trúng điểm thứ mấy),
  // dùng để quyết định "chọn cả path" (xem selectWholePath/handlePointerDown). Tăng tạm
  // raycaster.params.Line.threshold vì THREE.Line mặc định rất khó bắt trúng (đường mảnh 1px, không có bề
  // dày thật trong không gian 3D) — trả lại giá trị cũ ngay sau để không ảnh hưởng raycast khác dùng
  // chung raycasterRef.
  // SỬA (nhiều path) — trả về ĐÚNG id path bị trúng (null = không trúng path nào) thay vì boolean, để
  // handlePointerDown biết nên chọn đúng path nào trong số nhiều path đang có trong cảnh. Duyệt từng path
  // (số path thường rất nhỏ, vài chục trở xuống — xem ghi chú ở pathsRef) tới khi trúng cái đầu tiên.
  function pickPathAnywhereAt(clientX: number, clientY: number): string | null {
    const mount = mountRef.current;
    const camera = cameraRef.current;
    if (!mount || !camera) return null;
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = raycasterRef.current;
    raycaster.setFromCamera(mouse, camera);
    const prevLineThreshold = raycaster.params.Line?.threshold;
    // SỬA (phản hồi thật user: "bắt chuột và di chuyển khó") — 0.12 cũng quá nhỏ (cùng lý do như hitbox
    // chấm ở trên), tăng lên 0.3 cho dễ bấm trúng dọc đường nối hơn.
    // SỬA (phản hồi thật user: "giảm độ bắt chuột của tay di chuyển xuống") — 0.3 lại quá rộng, hạ về
    // 0.16 — vẫn dễ bấm trúng đường hơn bản gốc 0.12 nhưng không còn bắt nhầm lúc chỉ định bấm chỗ khác.
    // SỬA (phản hồi thật user: "tăng lên 1 tý" — nhích lên 0.2.
    // SỬA (phản hồi thật user: "tăng thêm 1 tý" — nhích tiếp lên 0.24.
    raycaster.params.Line = { threshold: 0.24 };
    let hitId: string | null = null;
    for (const path of pathsRef.current.values()) {
      if (!path.group || path.points.length === 0) continue;
      path.group.updateMatrixWorld(true);
      const hits = raycaster.intersectObjects(path.group.children, false);
      if (hits.length > 0) {
        hitId = path.id;
        break;
      }
    }
    raycaster.params.Line = { threshold: prevLineThreshold ?? 1 };
    return hitId;
  }
  // Tô sáng/trả về màu gốc TOÀN BỘ path (đường + mũi tên) khi được "chọn" (xem selectWholePath) — khác
  // updatePathPointHover (chỉ tô 1 chấm riêng lẻ lúc đang editing từng điểm).
  function highlightPath(id: string, active: boolean) {
    const group = pathsRef.current.get(id)?.group;
    if (!group) return;
    const color = active ? PATH_POINT_HOVER_COLOR : 0x38bdf8;
    for (const child of group.children) {
      if (!child.userData.isPathLine) continue;
      const mat = (child as THREE.Mesh | THREE.Line).material as THREE.MeshBasicMaterial | THREE.LineBasicMaterial;
      mat.color.setHex(color);
    }
  }
  function pathCentroid(id: string): THREE.Vector3 {
    const points = pathsRef.current.get(id)?.points ?? [];
    const c = new THREE.Vector3();
    for (const p of points) c.add(p);
    if (points.length > 0) c.divideScalar(points.length);
    return c;
  }
  // SỬA (nhiều path) — báo lên cha TOÀN BỘ danh sách path hiện có (id + tên "Path N") mỗi khi path được
  // tạo/xoá, cho panel sidebar vẽ list chọn/xoá (xem onPathListChange).
  function reportPathList() {
    onPathListChange?.(
      Array.from(pathsRef.current.values()).map((p) => ({ id: p.id, name: p.name, targetUrl: p.targetUrl, secondaryTargetUrls: p.secondaryTargetUrls }))
    );
  }
  // Tạo 1 path MỚI hoàn toàn trống (không có điểm nào), thêm vào pathsRef, trả về id — thay cho hành vi cũ
  // "xoá path cũ, dùng lại 1 slot toàn cục duy nhất" (xem togglePathMode).
  function createNewPath(): string {
    pathCounterRef.current += 1;
    const id = `path-${pathCounterRef.current}`;
    const path: PathState = {
      id,
      name: `Path ${pathCounterRef.current}`,
      points: [],
      group: null,
      transform: { rotationX: 0, rotationY: 0, rotationZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
      targetUrl: null,
      secondaryTargetUrls: [],
    };
    pathsRef.current.set(id, path);
    reportPathList();
    return id;
  }
  // Xoá hẳn 1 path: dọn scene (dispose geometry/material) + gỡ gizmo nếu path đó đang "selected"/"active" +
  // xoá khỏi pathsRef + báo lại list — dùng CHUNG cho: nút "✕" trong sidebar (deletePathById), phím Delete/
  // Backspace lúc path đang chọn, và Cancel lúc đang vẽ path MỚI (huỷ path chưa Save — xem cancelPathMode).
  function deletePathInternal(id: string) {
    const path = pathsRef.current.get(id);
    if (!path) return;
    if (selectedPathIdRef.current === id) {
      highlightPath(id, false);
      selectedPathIdRef.current = null;
      setSelectedPathId(null);
      onPathSelect?.(null);
      onPathTargetChange?.(null);
      pathMoveControlsRef.current?.detach();
      if (pathMoveControlsRef.current) pathMoveControlsRef.current.enabled = false;
      if (pathMoveMidHandlesRef.current) pathMoveMidHandlesRef.current.visible = false;
    }
    const group = path.group;
    if (group) {
      sceneRef.current?.remove(group);
      for (const child of group.children) {
        if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
      }
    }
    pathsRef.current.delete(id);
    if (activePathIdRef.current === id) activePathIdRef.current = null;
    reportPathList();
  }
  // "Select from viewport"/sidebar list — chọn/xoá path THEO ĐÚNG id, expose qua handle (xem
  // selectPathById/deletePathById trong LocationPositionStage3DHandle).
  function selectPathById(id: string | null) {
    if (id === null) {
      deselectWholePath();
      return;
    }
    if (!pathsRef.current.has(id) || selectedPathIdRef.current === id) return;
    if (selectedPathIdRef.current) deselectWholePath();
    selectWholePath(id);
  }
  function deletePathById(id: string) {
    if (pathModeRef.current && activePathIdRef.current === id) {
      pathModeRef.current = false;
      setPathModeActive(false);
      endEditPathPoint();
      activePathIdRef.current = null;
    }
    deletePathInternal(id);
  }
  // THÊM (user hỏi tiếp "làm nhân bản path và props" sau khi đã có Nhân bản nhân vật) — Nhân bản 1 path:
  // chỉ copy HÌNH DẠNG thật (path.points, toạ độ world tuyệt đối), lệch nhẹ sang 1 bên để không chồng khít
  // lên path gốc. KHÔNG copy targetUrl/secondaryTargetUrls (nhân vật/camera đã gán đi path gốc) — nếu copy,
  // 2 path sẽ cùng tranh nhau điều khiển vị trí CÙNG 1 nhân vật đó (seekPathMotion/updatePathAnimation chạy
  // cho CẢ 2 path, "đua" ghi đè group.position lẫn nhau mỗi khung hình) — path mới nhân bản ra luôn ở
  // trạng thái "trống", tự gán đích lại nếu muốn. transform (rotationX/Y/Z, scaleX/Y/Z) CHỈ là sổ cộng dồn
  // nội bộ cho thao tác gõ số (xem setPathTransform, không phải transform ba chiều thật áp lên group) nên
  // reset về mặc định {0,0,0,1,1,1} giống hệt createNewPath(), không copy từ path gốc.
  function duplicatePathById(id: string): string | null {
    const source = pathsRef.current.get(id);
    if (!source || source.points.length === 0) return null;
    pathCounterRef.current += 1;
    const newId = `path-${pathCounterRef.current}`;
    const offset = new THREE.Vector3(0.5, 0, 0.5);
    const newPath: PathState = {
      id: newId,
      name: `Path ${pathCounterRef.current}`,
      points: source.points.map((p) => p.clone().add(offset)),
      group: null,
      transform: { rotationX: 0, rotationY: 0, rotationZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
      targetUrl: null,
      secondaryTargetUrls: [],
    };
    pathsRef.current.set(newId, newPath);
    rebuildPathVisual(newId);
    reportPathList();
    return newId;
  }
  // SỬA (phản hồi thật user: "... nó cũng sáng lên và tay cầm di chuyển cũng hiện lên, lúc này ta có thể
  // di chuyển") — path đã LƯU, bấm trúng bất kỳ đâu trên đường (không phải đang vẽ/editing từng điểm) thì
  // vào trạng thái "selected": sáng lên (highlightPath) + hiện tay cầm XYZ gắn tại TÂM path (pathCentroid)
  // để kéo dịch chuyển CẢ khối cùng lúc (xem pathMoveControls ở effect dựng scene). SỬA (nhiều path) —
  // nhận ĐÚNG id path cần chọn, thay cho giả định "chỉ có đúng 1 path tồn tại".
  function selectWholePath(id: string) {
    const path = pathsRef.current.get(id);
    if (!path || path.points.length === 0) return;
    // SỬA (phản hồi thật user, gửi ảnh chụp: "vẫn xuất hiện 2 tay kéo" — chọn nhân vật đã tự bỏ chọn path
    // từ trước (xem nhánh pickPathAnywhereAt trong handlePointerDown), nhưng chiều NGƯỢC LẠI thì chưa:
    // chọn path không hề bỏ chọn nhân vật đang gắn gizmo, nên cả 2 tay cầm cùng hiện 1 lúc nếu trước đó đã
    // lỡ chọn 1 nhân vật — bỏ chọn nhân vật NGAY ở đây để chỉ còn đúng 1 tay cầm tại 1 thời điểm, đối
    // xứng với hành vi chọn nhân vật.
    if (attachedGroupRef.current) deselectCharacter();
    selectedPathIdRef.current = id;
    setSelectedPathId(id);
    onPathSelect?.(id);
    // SỬA (phản hồi thật user: panel "Apply to" cần biết lựa chọn HIỆN TẠI mỗi lần path được chọn lại
    // (vd panel vừa unmount/remount lúc bỏ-rồi-chọn-lại) — báo lại giá trị đang có trong ref, không chỉ
    // báo lúc THAY ĐỔI (setPathTarget), để dropdown không bao giờ hiện sai/trống dù giá trị thật vẫn còn.
    onPathTargetChange?.(path.targetUrl);
    reportPathTransform(id);
    highlightPath(id, true);
    const dummy = pathMoveDummyRef.current;
    const controls = pathMoveControlsRef.current;
    if (!dummy || !controls) return;
    const c = pathCentroid(id);
    dummy.position.copy(c);
    // SỬA (giống bug đã gặp ở pickPathPointAt: raycast tưởng tay cầm ở gốc toạ độ, luôn trượt) — dummy
    // VỪA set position chưa qua lần render nào nên matrixWorld còn là ma trận identity. CHƯA đủ chỉ cập
    // nhật matrixWorld của dummy — bản thân "tay cầm" (controls.getHelper(), 1 Object3D RIÊNG add thẳng
    // vào scene) tự tính lại vị trí/tỉ lệ dựa trên object.matrixWorld + camera bên trong updateMatrixWorld
    // override CỦA RIÊNG TransformControls, bình thường chỉ chạy mỗi khung hình render — ép chạy NGAY cả
    // 2 (dummy rồi tới helper) để bấm/kéo dùng được dù chưa có khung hình nào vẽ lại sau lúc chọn.
    dummy.updateMatrixWorld(true);
    pathMoveLastPosRef.current.copy(c);
    controls.attach(dummy);
    controls.getHelper().updateMatrixWorld(true);
    controls.enabled = true;
    // SỬA (phản hồi thật user: "bên path cũng có chức năng kéo to nhỏ") — hiện 3 ô vuông mid-shaft cùng
    // lúc với tay cầm di chuyển — gọi NGAY ở đây (không chờ vòng lặp render, tin cậy hơn hẳn — xem ghi
    // chú ở objectChange bên dưới) để vị trí đúng NGAY LÚC chọn, không phải đợi tới lần kéo đầu tiên.
    updatePathMoveMidHandlesFollow();
    if (pathMoveMidHandlesRef.current) pathMoveMidHandlesRef.current.visible = true;
  }
  function deselectWholePath() {
    const id = selectedPathIdRef.current;
    if (id) highlightPath(id, false);
    selectedPathIdRef.current = null;
    setSelectedPathId(null);
    onPathSelect?.(null);
    pathMoveControlsRef.current?.detach();
    if (pathMoveControlsRef.current) pathMoveControlsRef.current.enabled = false;
    if (pathMoveMidHandlesRef.current) pathMoveMidHandlesRef.current.visible = false;
  }
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Apply to / Select target / Select from viewport"
  // — "hãy làm 2 cái này") — tra group nhân vật thật trong scene theo ĐÚNG url, dùng chung pattern với
  // placeOnObjectBelow (userData.isCharacterMannequin + userData.characterUrl, lọc bỏ camera/nhãn tên).
  function findCharacterGroupByUrl(characterUrl: string): THREE.Group | null {
    const scene = sceneRef.current;
    if (!scene) return null;
    return (
      (scene.children.find(
        (c) => c.userData.isCharacterMannequin === true && c.userData.characterUrl === characterUrl && c.userData.isCameraObject !== true
      ) as THREE.Group | undefined) ?? null
    );
  }
  // "Select target" (dropdown bên panel) — gán thẳng theo url, không cần tương tác gì thêm trong khung 3D.
  // SỬA (phản hồi thật user: "nhân vật hay camera, ta chọn cái nào thì cái đó lập tức chuyển đến vị trí
  // điểm đầu của path" — trước đây hàm này CHỈ gán đích để dùng lúc Save (startPathAnimation), KHÔNG di
  // chuyển gì ngay lúc chọn — đúng ý user là phải TELEPORT ngay lập tức tới pathPointsRef[0], không đợi
  // Save). id dùng CHUNG 1 namespace cho cả nhân vật (characterUrl) lẫn camera (cũng lưu trong field
  // characterUrl — xem findCameraGroup) nên thử tìm nhân vật trước, không thấy thì thử camera.
  // SỬA (phản hồi thật user, "Facing: Path/Original") — hướng tiếp tuyến của path tại điểm ĐẦU (t=0),
  // dùng ĐÚNG đường cong Catmull-Rom giống hệt rebuildPathVisual/startPathAnimation (không phải nối thẳng
  // điểm 0->1) để hướng xoay khớp ĐÚNG hình path thật nhìn thấy, kể cả khi path cong ngay từ đầu.
  function getPathStartDirection(pathId: string): THREE.Vector3 | null {
    const points = pathsRef.current.get(pathId)?.points ?? [];
    if (points.length < 2) return null;
    const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
    const dir = curve.getTangentAt(0);
    return dir.lengthSq() > 0.0001 ? dir : null;
  }
  // SỬA (nhiều path) — tra path nào (trong số nhiều path) đang có targetUrl = url này, thay cho đọc thẳng
  // 1 ref toàn cục pathTargetUrlRef cũ (giả định chỉ có đúng 1 path tồn tại) — dùng ở setPathFacing và ở
  // nhánh "lock-to-path" (dragging-changed của transformControls nhân vật/camera).
  function findPathTargetingUrl(url: string): PathState | null {
    for (const p of pathsRef.current.values()) if (p.targetUrl === url) return p;
    return null;
  }
  // SỬA (nhiều path) — pathId: ĐÚNG path nào đang gán đích này (trước đây ngầm hiểu luôn là path duy nhất).
  function setPathTarget(pathId: string, targetId: string | null) {
    const path = pathsRef.current.get(pathId);
    if (!path) return;
    // Gán đích mới cho path này thì "cướp" lại đích đó khỏi path khác (nếu có) — giữ đúng cardinality 1:1
    // nhân vật/camera <-> path cũ (trước đây chỉ có 1 path nên không cần lo tranh chấp này).
    if (targetId) {
      for (const p of pathsRef.current.values()) {
        if (p.id !== pathId && p.targetUrl === targetId) p.targetUrl = null;
      }
      // SỬA (gán nhiều đích) — nếu targetId vừa được gán làm đích CHÍNH của path NÀY mà trước đó đang là
      // đích PHỤ của chính path này thì gỡ khỏi danh sách phụ (tránh trùng/mâu thuẫn — xem
      // addPathSecondaryTarget).
      path.secondaryTargetUrls = path.secondaryTargetUrls.filter((u) => u !== targetId);
    }
    path.targetUrl = targetId;
    if (pathId === selectedPathIdRef.current) onPathTargetChange?.(targetId);
    // SỬA (phản hồi thật user: "khi đã chọn nhân vật vào path thì xuất hiện ô path") — báo lại NGAY danh
    // sách path (kèm targetUrl mới) lên state cha mỗi khi gán/bỏ gán đích, không chỉ lúc tạo/xoá path —
    // để khung timeline vẽ được hàng "Path" cho đúng nhân vật ngay khi vừa gán, không cần đợi thao tác
    // nào khác (vd thêm/xoá path) mới tình cờ cập nhật theo.
    reportPathList();
    if (!targetId) return;
    const id = targetId;
    const points = path.points;
    if (points.length === 0) return;
    const startPoint = points[0];
    const charGroup = findCharacterGroupByUrl(id);
    if (charGroup) {
      // SỬA (phản hồi thật user: "khi đã gộp các vật thể hay nhân vật với nhau sau đó gắn vào path thì
      // vật thể đã bị tách ra, chức năng gộp bị mất" — gán 1 người trong nhóm "gộp" (characters[].groupId)
      // làm đích path trước đây CHỈ dịch chuyển ĐÚNG người đó về điểm đầu path, không đụng gì tới các
      // thành viên còn lại trong nhóm — trông như nhóm bị "xé" ra làm 2 nơi. Lưu vị trí CŨ trước khi
      // snap, để tính đúng ĐỘ DỊCH CHUYỂN rồi cộng THÊM vào mọi thành viên khác cùng nhóm (y hệt cách
      // kéo gizmo của 1 người trong nhóm đã làm ở transformControls "objectChange" — xem groupDragPrevRef),
      // giữ nguyên vị trí TƯƠNG ĐỐI giữa các thành viên khi 1 người bị path "hút" đi.
      const oldCharPos = charGroup.position.clone();
      const oldCharRotY = charGroup.rotation.y;
      charGroup.position.copy(startPoint);
      const facing = (charGroup.userData.pathFacing as "path" | "original" | undefined) ?? "path";
      // SỬA (phản hồi thật user: "Original nhân vật không trả về ban đầu") — CHỤP LẠI (snapshot) đúng
      // hướng xoay THẬT TRƯỚC KHI path can thiệp, CHỈ 1 LẦN DUY NHẤT (preFacingRotationY còn undefined —
      // nếu đã có rồi, đây là lần xoay qua lại Path/Original kế tiếp, không được ghi đè mất "bản gốc" thật
      // bằng rotation đã bị path xoay lệch từ trước) — xem ghi chú đầy đủ ở PositionedCharacter.
      // preFacingRotationY. Chụp TRƯỚC khi áp dụng facing="path" bên dưới, dù facing hiện tại là gì.
      if (charGroup.userData.preFacingRotationY === undefined) {
        charGroup.userData.preFacingRotationY = charGroup.rotation.y;
        onCharacterPreFacingRotation?.(id, charGroup.rotation.y);
      }
      if (facing === "path") {
        // "path" — xoay mặt theo tiếp tuyến path ngay lúc đặt vào điểm đầu.
        const dir = getPathStartDirection(pathId);
        if (dir) {
          charGroup.rotation.y = Math.atan2(dir.x, dir.z);
          // SỬA (lỗi thật phát hiện lúc test: xoay xong, bấm chọn lại nhân vật là rotation TRỞ VỀ 0) — effect
          // "Dựng lại mannequin" đọc rotationY từ PositionedCharacter (state bên cha) để dựng group MỖI lần
          // re-render, ghi đè mất rotation vừa set thẳng ở đây nếu không báo ngược lên state cha ngay —
          // cùng lý do onCharacterMove ở dưới phải gọi mỗi khi dời vị trí trực tiếp kiểu này.
          onCharacterRotate?.(id, charGroup.rotation.y);
        }
      } else {
        // "original" — XOAY TRẢ VỀ đúng hướng đã chụp ở trên (không phải "đứng yên tại chỗ hiện tại").
        const original = charGroup.userData.preFacingRotationY as number;
        charGroup.rotation.y = original;
        onCharacterRotate?.(id, original);
      }
      reportTransform(charGroup, id);
      if (attachedGroupRef.current === charGroup) attachTranslateHandle(charGroup);
      // SỬA (phản hồi thật user: "nhân vật khi gắn lên path trục tung (Y) chưa khoá" — lỗi thật: trước đây
      // thiếu gọi onCharacterElevate ở đây — charGroup.position.y VỪA được set đúng theo startPoint.y
      // (copy() ở trên set cả 3 trục), nhưng chỉ là object 3D THẬT, không phải state cha. onCharacterMove
      // ngay bên dưới đổi state `characters` → kích hoạt effect "Dựng lại mannequin" chạy lại → effect đó
      // ĐỌC elevationY TỪ STATE CHA (ch.elevationY ?? 0) để set lại group.position.y — nếu field này chưa
      // được cập nhật (còn giữ giá trị CŨ từ lần kéo elevate trước đó, trước khi gán lên path), Y bị GHI
      // ĐÈ NGƯỢC LẠI giá trị cũ ngay khung hình kế tiếp, y hệt lý do onCharacterRotate phải gọi ở trên.
      onCharacterElevate?.(id, charGroup.position.y);
      if (onCharacterMove) {
        const x = Math.min(1, Math.max(0, charGroup.position.x / 5 + 0.5));
        const depth = Math.min(5, Math.max(0, -charGroup.position.z));
        const y = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
        onCharacterMove(id, { x, y });
      }
      // SỬA (cùng lý do trên, nay XOAY CẢ góc nữa — xem ghi chú đầy đủ ở propagateGroupMove) — dùng chung
      // đúng 1 hàm propagateGroupMove (orbit vị trí QUANH đích chính + cộng dồn góc xoay) cho mọi thành
      // viên khác cùng nhóm "gộp", thay vì tự cộng delta vị trí thuần tại đây như trước — nếu không, thành
      // viên bị kéo theo (vd nhân vật ngồi trên xe) sẽ giữ NGUYÊN góc xoay cũ trong khi xe đã xoay theo
      // facing="path", lệch hẳn khỏi yên xe.
      propagateGroupMove(id, charGroup, oldCharPos, true, oldCharRotY);
      return;
    }
    const camGroup = findCameraGroup(id);
    if (camGroup) {
      const oldCamPos = camGroup.position.clone();
      const oldCamRotY = camGroup.rotation.y;
      camGroup.position.copy(startPoint);
      const facing = (camGroup.userData.pathFacing as "path" | "original" | undefined) ?? "path";
      // SỬA (phản hồi thật user: "Original nhân vật không trả về ban đầu", áp dụng tương tự cho camera) —
      // chụp lại CẢ rotation (x/y/z, camera có thể nghiêng/ngẩng chứ không chỉ xoay ngang như nhân vật) LẪN
      // Look-at đang có (nếu có) TRƯỚC KHI path can thiệp lần đầu, để "Original" biết trả về ĐÚNG hướng
      // nhắm cũ — camera không bị effect "Dựng lại mannequin" xoá/dựng lại (xem old.forEach loại trừ
      // isCameraObject) nên set thẳng userData là đủ, không cần persist qua state cha như nhân vật.
      if (camGroup.userData.preFacingRotation === undefined) {
        camGroup.userData.preFacingRotation = { x: camGroup.rotation.x, y: camGroup.rotation.y, z: camGroup.rotation.z };
        camGroup.userData.preFacingLookAt = (camGroup.userData.lookAt as THREE.Vector3 | undefined)?.clone();
      }
      if (facing === "path") {
        // SỬA (phản hồi thật user: "path của camera sai hướng" — lỗi thật: dùng CHUNG công thức
        // "rotation.y = atan2(dir.x, dir.z)" với nhân vật, nhưng camera (object3D mặc định "nhìn" theo
        // trục -Z cục bộ, khác hẳn quy ước +Z của model nhân vật) cần thêm 1 bước lật 180° nữa mới ra đúng
        // hướng — xem orientCameraGroupAt (group.lookAt(target) RỒI group.rotateY(Math.PI)), chỗ DUY NHẤT
        // trong file này đã test đúng quy ước xoay camera. Tái dùng THẲNG hàm đó (nhắm tới 1 điểm tưởng
        // tượng cách 1 đơn vị dọc hướng tiếp tuyến path) thay vì tự viết lại công thức rotation.y riêng —
        // đảm bảo khớp ĐÚNG quy ước đã test, không lệch 180° như trước.
        const dir = getPathStartDirection(pathId);
        if (dir) {
          camGroup.userData.lookAt = undefined;
          orientCameraGroupAt(camGroup, camGroup.position.clone().add(dir));
        }
      } else {
        // "original" — XOAY TRẢ VỀ đúng hướng/Look-at đã chụp ở trên.
        const preLookAt = camGroup.userData.preFacingLookAt as THREE.Vector3 | undefined;
        const preRot = camGroup.userData.preFacingRotation as { x: number; y: number; z: number } | undefined;
        if (preLookAt) {
          camGroup.userData.lookAt = preLookAt;
          orientCameraGroupAt(camGroup, preLookAt);
        } else if (preRot) {
          camGroup.rotation.set(preRot.x, preRot.y, preRot.z);
        }
      }
      if (attachedGroupRef.current === camGroup) attachTranslateHandle(camGroup);
      syncPreviewCamFrom(camGroup);
      reportCameraTransform(camGroup);
      // SỬA (cùng lý do ở nhánh nhân vật phía trên, nay XOAY CẢ góc nữa) — camera cũng có thể là thành viên
      // 1 nhóm "gộp", gán camera này làm đích path cũng phải kéo theo (dịch chuyển + xoay quanh camera) mọi
      // thành viên khác cùng nhóm — dùng chung propagateGroupMove, lấy rotDelta từ ĐÚNG thành phần Y đã đổi
      // (camGroup.rotation.y sau orientCameraGroupAt), dù rotation camera còn có X/Z (nghiêng/ngẩng) không
      // orbit theo — nhất quán với applyRingDrag vốn cũng chỉ orbit nhóm theo trục Y.
      propagateGroupMove(id, camGroup, oldCamPos, true, oldCamRotY);
    }
  }
  // SỬA (phản hồi thật user: "1 path cho phép gán nhiều đích cùng lúc" — xác nhận qua chat) — thêm/bớt 1
  // "đích phụ" (secondaryTargetUrls) vào path này — KHÔNG đụng gì tới đích chính (targetUrl) hay bất kỳ
  // hành vi lock-to-path/snap-điểm-đầu/facing nào (những thứ đó vẫn CHỈ áp dụng cho targetUrl, xem
  // setPathTarget) — đích phụ chỉ đơn giản ĐƯỢC ĐI DỌC path khi Play/scrub (xem updatePathAnimation/
  // setPathPlaybackActive/seekPathMotion, đã sửa để lặp qua CẢ targetUrl LẪN secondaryTargetUrls). 1 nhân
  // vật/camera KHÔNG được vừa là đích chính CỦA path này VỪA là đích phụ (trùng, vô nghĩa) — cũng không cho
  // làm đích phụ nếu ĐANG là đích CHÍNH của path này (phải bỏ đích chính trước, qua dropdown "Select
  // target") — nhưng CHO PHÉP làm đích phụ dù đang là đích chính/phụ của 1 path KHÁC (khác hẳn đích chính:
  // 1 path 1 đích chính, nhưng 1 nhân vật có thể đi phụ trên NHIỀU path cùng lúc nếu muốn).
  function addPathSecondaryTarget(pathId: string, characterUrl: string) {
    const path = pathsRef.current.get(pathId);
    if (!path || path.targetUrl === characterUrl || path.secondaryTargetUrls.includes(characterUrl)) return;
    path.secondaryTargetUrls = [...path.secondaryTargetUrls, characterUrl];
    reportPathList();
  }
  function removePathSecondaryTarget(pathId: string, characterUrl: string) {
    const path = pathsRef.current.get(pathId);
    if (!path) return;
    path.secondaryTargetUrls = path.secondaryTargetUrls.filter((u) => u !== characterUrl);
    reportPathList();
  }
  // SỬA (phản hồi thật user, "Facing: Path/Original") — đổi chế độ xoay mặt khi đứng trên path, dùng
  // CHUNG 1 id cho cả nhân vật/camera giống hệt setPathTarget (xem ghi chú ở đó) — chỉ đổi cờ lưu trong
  // userData, KHÔNG tự áp dụng lại ngay (áp dụng lúc setPathTarget kế tiếp hoặc lúc Save đi path); nếu vật
  // thể ĐANG đứng đúng điểm đầu path (đã gán làm đích) thì áp dụng lại ngay để panel/khung 3D khớp tức thì.
  function setPathFacing(id: string, facing: "path" | "original") {
    const group = findCharacterGroupByUrl(id) ?? findCameraGroup(id);
    if (!group) return;
    group.userData.pathFacing = facing;
    // SỬA (phản hồi thật user: "khi nhấn vào Original chưa được" — xem ghi chú đầy đủ ở
    // PositionedCharacter.pathFacing) — camera KHÔNG qua effect "Dựng lại mannequin" (không bị xoá/dựng
    // lại theo state cha, xem old.forEach loại trừ isCameraObject) nên set thẳng userData là đủ, SỐNG SÓT
    // bình thường; nhân vật thì BẮT BUỘC phải báo ngược lên state cha (onCharacterPathFacing) để field này
    // không bị mất ngay lần dựng lại kế tiếp.
    if (group.userData.isCameraObject !== true) onCharacterPathFacing?.(id, facing);
    const targetingPath = findPathTargetingUrl(id);
    if (targetingPath) setPathTarget(targetingPath.id, id);
    else reportTransform(group, id);
  }
  // SỬA (phản hồi thật user: "gắn cố định lên path — 1 nút bên cạnh nút Path, chỉ khi nhấn mới kéo ra
  // được") — đổi khoá/mở khoá, cùng pattern setPathFacing ở trên (camera set thẳng userData là đủ, nhân
  // vật phải báo ngược lên state cha để sống sót qua "Dựng lại mannequin"). Không cần gọi lại setPathTarget
  // ở đây — đổi cờ không làm thay đổi gì vị trí/hướng NGAY LẬP TỨC, chỉ ảnh hưởng LẦN kéo-thả tiếp theo
  // (xem "dragging-changed" của transformControls).
  function setPathLocked(id: string, locked: boolean) {
    const group = findCharacterGroupByUrl(id) ?? findCameraGroup(id);
    if (!group) return;
    group.userData.pathLocked = locked;
    if (group.userData.isCameraObject !== true) onCharacterPathLocked?.(id, locked);
  }
  // "Select from viewport" — bật cờ chờ cú bấm TIẾP THEO (xem đầu handlePointerDown), không làm gì thêm ở
  // đây (raycast thật diễn ra lúc bấm, không phải lúc gọi hàm này). SỬA (nhiều path) — ghi nhớ ĐÚNG path
  // nào đang chờ gán đích (trước đây ngầm hiểu luôn là path duy nhất).
  function enterPathTargetPickMode(pathId: string) {
    pathTargetPickPendingIdRef.current = pathId;
    pathTargetPickModeRef.current = true;
  }
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Transform" kiểu topview.ai — "làm thông số của
  // path") — sửa tay qua panel, cùng tinh thần setCameraTransform nhưng path không có 1 Object3D .position/
  // .rotation/.scale thật để gán thẳng (chỉ là mảng điểm tuyệt đối) nên mọi field đều áp dụng như 1 phép
  // biến đổi lên TOÀN BỘ pathPointsRef: Position = dời đều theo delta (so với centroid hiện tại); Rotation/
  // Scale = áp quanh centroid theo ĐÚNG phần chênh lệch (delta) so với giá trị lũy kế đang theo dõi
  // (pathTransformRef) — không phải gán thẳng giá trị tuyệt đối lên điểm, vì điểm không "nhớ" trạng thái
  // gốc 0°/1× để so sánh lại từ đầu mỗi lần.
  function setPathTransform(
    pathId: string,
    t: Partial<{
      positionX: number;
      positionY: number;
      positionZ: number;
      rotationXDeg: number;
      rotationYDeg: number;
      rotationZDeg: number;
      scaleX: number;
      scaleY: number;
      scaleZ: number;
    }>
  ) {
    const path = pathsRef.current.get(pathId);
    if (!path || path.points.length === 0) return;
    const tAxis = path.transform;
    // SỬA (phản hồi thật user, gửi ảnh Nam_1 đứng lệch hẳn khỏi path: path đã gắn nhân vật/camera làm
    // đích (targetUrl) nhưng gõ số Position/Rotation/Scale ở panel "Transform" trước đây chỉ đổi
    // path.points, không đụng tới group thật) — tra group ĐÍCH 1 LẦN ở đầu hàm, rồi áp ĐÚNG CÙNG 1 chuỗi
    // phép biến đổi (dời/xoay/co giãn, từng bước quanh ĐÚNG centroid tại thời điểm đó) lên 1 điểm đại diện
    // vị trí group — xen kẽ NGAY SAU mỗi bước path.points biến đổi, dùng chung biến `c` của bước đó, để
    // group luôn "dính" đúng vào path y hệt cách path.points tự biến đổi quanh nhau.
    const targetGroup = path.targetUrl ? (findCharacterGroupByUrl(path.targetUrl) ?? findCameraGroup(path.targetUrl) ?? null) : null;
    const targetPos = targetGroup?.position.clone() ?? null;

    if (t.positionX !== undefined || t.positionY !== undefined || t.positionZ !== undefined) {
      const c = pathCentroid(pathId);
      const delta = new THREE.Vector3(
        t.positionX !== undefined ? t.positionX - c.x : 0,
        t.positionY !== undefined ? t.positionY - c.y : 0,
        t.positionZ !== undefined ? t.positionZ - c.z : 0
      );
      path.points = path.points.map((p) => p.clone().add(delta));
      targetPos?.add(delta);
    }

    const rotations: [THREE.Vector3, number | undefined, "rotationX" | "rotationY" | "rotationZ"][] = [
      [new THREE.Vector3(1, 0, 0), t.rotationXDeg, "rotationX"],
      [new THREE.Vector3(0, 1, 0), t.rotationYDeg, "rotationY"],
      [new THREE.Vector3(0, 0, 1), t.rotationZDeg, "rotationZ"],
    ];
    for (const [axisVec, deg, key] of rotations) {
      if (deg === undefined) continue;
      const newRad = THREE.MathUtils.degToRad(deg);
      const deltaRad = newRad - tAxis[key];
      if (Math.abs(deltaRad) > 1e-9) {
        const c = pathCentroid(pathId);
        path.points = path.points.map((p) => p.clone().sub(c).applyAxisAngle(axisVec, deltaRad).add(c));
        targetPos?.sub(c).applyAxisAngle(axisVec, deltaRad).add(c);
      }
      tAxis[key] = newRad;
    }

    const scales: ["x" | "y" | "z", number | undefined, "scaleX" | "scaleY" | "scaleZ"][] = [
      ["x", t.scaleX, "scaleX"],
      ["y", t.scaleY, "scaleY"],
      ["z", t.scaleZ, "scaleZ"],
    ];
    for (const [axisKey, val, key] of scales) {
      if (val === undefined) continue;
      const newVal = Math.max(0.05, val);
      const cur = tAxis[key];
      if (Math.abs(cur) > 1e-9) {
        const factor = newVal / cur;
        const c = pathCentroid(pathId);
        path.points = path.points.map((p) => {
          const np = p.clone();
          np[axisKey] = c[axisKey] + (p[axisKey] - c[axisKey]) * factor;
          return np;
        });
        if (targetPos) targetPos[axisKey] = c[axisKey] + (targetPos[axisKey] - c[axisKey]) * factor;
      }
      tAxis[key] = newVal;
    }

    if (targetGroup && targetPos && path.targetUrl) {
      targetGroup.position.copy(targetPos);
      if (attachedGroupRef.current === targetGroup) attachTranslateHandle(targetGroup);
      reportTransform(targetGroup, path.targetUrl);
      onCharacterElevate?.(path.targetUrl, targetGroup.position.y);
      // Xem ghi chú đầy đủ ở onCharacterWorldXZ/pathWorldX/pathWorldZ — world X/Z tuyệt đối, không clamp.
      onCharacterWorldXZ?.(path.targetUrl, targetGroup.position.x, targetGroup.position.z);
      if (onCharacterMove) {
        const nx = Math.min(1, Math.max(0, targetGroup.position.x / 5 + 0.5));
        const depth = Math.min(5, Math.max(0, -targetGroup.position.z));
        const ny = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
        onCharacterMove(path.targetUrl, { x: nx, y: ny });
      }
    }

    const dummy = pathMoveDummyRef.current;
    if (dummy && pathId === selectedPathIdRef.current) {
      const finalCentroid = pathCentroid(pathId);
      dummy.position.copy(finalCentroid);
      dummy.updateMatrixWorld(true);
      pathMoveLastPosRef.current.copy(finalCentroid);
      pathMoveControlsRef.current?.getHelper().updateMatrixWorld(true);
      updatePathMoveMidHandlesFollow();
    }
    rebuildPathVisual(pathId);
    reportPathTransform(pathId);
  }
  // Raycast riêng cho các chấm điểm path (+ hitbox vô hình đi kèm) — dùng để vừa KÉO chỉnh sửa 1 điểm có
  // sẵn (đang ở chế độ edit), vừa phát hiện "bấm trúng path đã lưu" để tự mở lại edit mode (xem
  // handlePointerDown) — cùng pattern pickScaleHandleAt/pickMoveMidHandleAt đã dùng cho các tay cầm khác.
  function pickPathPointAt(clientX: number, clientY: number): number | null {
    const mount = mountRef.current;
    const camera = cameraRef.current;
    const activePath = activePathIdRef.current ? pathsRef.current.get(activePathIdRef.current) : undefined;
    const group = activePath?.group;
    if (!mount || !camera || !group) return null;
    // SỬA (bấm trúng điểm vừa vẽ xong KHÔNG nhận ra, cứ thêm điểm mới đè lên) — điểm vừa add vào group
    // bằng group.add() chưa qua 1 lần render nào nên matrixWorld còn là ma trận identity (chưa áp dụng
    // position thật), khiến raycast tưởng điểm đang ở gốc toạ độ (0,0,0) và luôn trượt. Ép cập nhật
    // matrixWorld ngay trước khi raycast để luôn khớp vị trí thật, kể cả khi bấm ngay sau khi vừa vẽ.
    group.updateMatrixWorld(true);
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(mouse, camera);
    const targets = group.children.filter((c) => c.userData.pathPointIndex !== undefined);
    const hits = raycasterRef.current.intersectObjects(targets, false);
    if (hits.length === 0) return null;
    return (hits[0].object.userData.pathPointIndex as number) ?? null;
  }
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: "click an anchor, then drag the gizmo to move it"
  // — gắn tay cầm XYZ riêng (pathPointControlsRef) vào ĐÚNG điểm vừa bấm trúng, thay vì kéo tự do theo
  // mặt sàn như bản trước. endEditPathPoint gỡ tay cầm ra, gọi khi đổi sang điểm khác/thêm điểm mới/
  // Save/Cancel.
  function beginEditPathPoint(index: number) {
    const dummy = pathPointDummyRef.current;
    const controls = pathPointControlsRef.current;
    const activePath = activePathIdRef.current ? pathsRef.current.get(activePathIdRef.current) : undefined;
    const point = activePath?.points[index];
    if (!dummy || !controls || !point) return;
    pathEditingIndexRef.current = index;
    dummy.position.copy(point);
    // SỬA (phát hiện lúc test tay cầm di chuyển CẢ path: chỉ cập nhật matrixWorld của dummy là CHƯA đủ,
    // bản thân tay cầm (controls.getHelper()) cũng cần 1 lần updateMatrixWorld riêng mới raycast đúng
    // ngay lần bấm đầu — xem ghi chú đầy đủ ở selectWholePath) — áp dụng phòng ngừa luôn ở đây dù trước
    // giờ chưa thấy lỗi (có thể do tình cờ đã có 1 khung hình render xen giữa).
    dummy.updateMatrixWorld(true);
    controls.attach(dummy);
    controls.getHelper().updateMatrixWorld(true);
    controls.enabled = true;
    updatePathPointHover(index);
  }
  function endEditPathPoint() {
    pathEditingIndexRef.current = null;
    pathPointControlsRef.current?.detach();
    if (pathPointControlsRef.current) pathPointControlsRef.current.enabled = false;
    updatePathPointHover(null);
  }
  const PATH_POINT_HOVER_COLOR = 0xffd400;
  // SỬA (phản hồi thật user: "nhấp vào đường vẽ không sáng lên" — tô vàng ĐÚNG chấm đang hover/kéo (cả 2
  // cái hitbox + chấm nhìn thấy cùng index đều đổi, nhưng chỉ chấm nhìn thấy có material màu thật nên chỉ
  // nó thực sự đổi màu) — trả về màu GỐC đã lưu (userData.baseColor) cho mọi chấm khác, đúng màu riêng
  // từng điểm (đầu xanh lá/cuối đỏ/giữa trắng), không phải 1 màu chung.
  function updatePathPointHover(index: number | null) {
    const activePath = activePathIdRef.current ? pathsRef.current.get(activePathIdRef.current) : undefined;
    const group = activePath?.group;
    if (!group) return;
    for (const child of group.children) {
      if (child.userData.pathPointIndex === undefined) continue;
      const mesh = child as THREE.Mesh;
      const mat = mesh.material as THREE.MeshBasicMaterial;
      if (!mat.visible) continue; // hitbox vô hình, không có màu để tô
      mat.color.setHex(child.userData.pathPointIndex === index ? PATH_POINT_HOVER_COLOR : (child.userData.baseColor as number));
    }
  }
  // SỬA (phản hồi thật user, gửi ảnh mẫu banner "Editing path / Save (Esc) / Cancel") — bỏ hành vi
  // toggle đơn giản cũ (bấm lại = tắt, giữ nguyên path) — giờ nút trên thanh công cụ CHỈ dùng để BẮT ĐẦU
  // vẽ path mới (xoá path cũ, bật editing); thoát khỏi editing giờ ĐI QUA banner Save/Cancel (xem bên
  // dưới), không còn bấm lại đúng nút này để tắt nữa — bấm lại khi đang edit coi như Cancel (an toàn, dễ
  // đoán hơn là vô tình Save).
  // SỬA (nhiều path) — bấm "Vẽ path" giờ TẠO path MỚI (createNewPath) thay vì xoá path cũ dùng lại 1 slot
  // toàn cục duy nhất — path(s) đã lưu trước đó vẫn còn nguyên trong scene, không bị "Vẽ path" lần sau đè
  // mất nữa, khớp đúng yêu cầu "vẽ không giới hạn" path.
  function togglePathMode() {
    if (pathModeRef.current) {
      cancelPathMode();
      return;
    }
    deselectWholePath();
    const id = createNewPath();
    activePathIdRef.current = id;
    pathEditIsNewDrawRef.current = true;
    pathModeRef.current = true;
    setPathModeActive(true);
    rebuildPathVisual(id);
  }
  // SỬA (phản hồi thật user: "nếu muốn chỉnh sửa ta phải nhấn vào nút Editing path phía trên, sau đó mới
  // chỉnh sửa được bằng cách chọn vào các dấu chấm tròn") — vào submode chỉnh TỪNG điểm của path ĐANG CHỌN
  // (xem selectWholePath) — khác togglePathMode: KHÔNG xoá điểm cũ, không phải vẽ path mới.
  // pathEditIsNewDrawRef=false để cancelPathMode biết KHÔNG được xoá path (xem bên dưới).
  function enterEditPathSubmode() {
    const id = selectedPathIdRef.current;
    const path = id ? pathsRef.current.get(id) : undefined;
    if (!id || !path || path.points.length === 0) return;
    deselectWholePath();
    activePathIdRef.current = id;
    pathEditIsNewDrawRef.current = false;
    pathModeRef.current = true;
    setPathModeActive(true);
  }
  // Thoát submode chỉnh path. 2 trường hợp khác nhau (xem pathEditIsNewDrawRef):
  // - Đang vẽ path MỚI (từ nút "Vẽ path") — Cancel xoá sạch path này (chưa từng Save), không áp dụng gì.
  // - Đang chỉnh path ĐÃ LƯU có sẵn (từ nút "Editing path") — Cancel KHÔNG xoá path, chỉ thoát submode và
  //   quay lại trạng thái "selected" (vẫn còn tay cầm di chuyển cả khối) — path đã lưu không biến mất chỉ
  //   vì bấm Cancel lúc đang sửa 1 điểm.
  function cancelPathMode() {
    pathModeRef.current = false;
    setPathModeActive(false);
    endEditPathPoint();
    const id = activePathIdRef.current;
    activePathIdRef.current = null;
    if (!id) return;
    if (!pathEditIsNewDrawRef.current) {
      const path = pathsRef.current.get(id);
      if (path && path.points.length > 0) selectWholePath(id);
      return;
    }
    deletePathInternal(id);
  }
  // Lưu path đang vẽ — thoát editing, GIỮ NGUYÊN hình vẽ path trên lưới làm dấu vết tham khảo. "Ứng dụng"
  // thật của path: nếu đang có 1 nhân vật được chọn VÀ path có ít nhất 2 điểm, cho nhân vật đó TỰ ĐI dọc
  // theo đúng path vừa vẽ (xem startPathAnimation/updatePathAnimation) — demo trực quan path dùng để làm
  // gì, không chỉ là nét vẽ trang trí.
  function savePathMode() {
    pathModeRef.current = false;
    setPathModeActive(false);
    endEditPathPoint();
    // SỬA (phản hồi thật user: "bỏ chức năng đi trên path đi, cái đó làm sau" — TẮT HẲN việc tự động cho
    // nhân vật đi dọc path ngay lúc Save, chưa xoá code (startPathAnimation/updatePathAnimation vẫn còn
    // nguyên, chỉ không còn ai gọi tới) để làm lại sau dễ dàng hơn, không phải viết lại từ đầu. Trước đây:
    // ưu tiên nhân vật đã gán làm đích qua dropdown/"Select from viewport" (giờ pathTargetUrl per-path),
    // không có thì rơi về nhân vật đang gắn gizmo lúc bấm Save, rồi gọi startPathAnimation(group, url,
    // curvePoints) lấy mẫu dày trên đường cong Catmull-Rom (không cắt góc).
    const id = activePathIdRef.current;
    activePathIdRef.current = null;
    if (!id) return;
    const path = pathsRef.current.get(id);
    if (!path) return;
    // SỬA (phản hồi thật user: path đã lưu quay lại trạng thái "selected" — sáng lên + tay cầm di chuyển
    // cả khối — thay vì biến mất không còn gì, khớp đúng vòng lặp chọn -> sửa -> lưu -> vẫn đang chọn.
    // SỬA (nhiều path) — path Save xong mà KHÔNG có điểm nào (bấm "Vẽ path" rồi Save ngay) thì xoá hẳn,
    // tránh để lại 1 entry rỗng vô dụng lẫn vĩnh viễn trong sidebar list "Paths đã vẽ".
    if (path.points.length > 0) selectWholePath(id);
    else deletePathInternal(id);
  }
  // SỬA (gán nhiều đích — "1 path cho phép gán nhiều đích cùng lúc") — pathAnimRef giờ đánh khoá theo
  // `${pathId}:${url}` thay vì chỉ `pathId`, vì 1 path giờ có thể có NHIỀU walker (1 đích chính +
  // secondaryTargetUrls) cùng đi lúc, mỗi walker cần elapsedMs/playing RIÊNG (người phụ có thể đang đi dở
  // trong khi người chính đã Dừng, v.v.) — animKey tách riêng để mọi chỗ gọi get/set/forEach đều dùng ĐÚNG
  // 1 công thức, không lặp lại rải rác.
  function pathAnimKey(pathId: string, url: string) {
    return `${pathId}:${url}`;
  }
  function startPathAnimation(pathId: string, group: THREE.Group, url: string, points: THREE.Vector3[]) {
    // SỬA (phản hồi thật user: "hãy làm chức năng di chuyển trên path") — Phát lại 1 path ĐANG tồn tại
    // entry (đã Dừng giữa chừng) chỉ cần bật lại `playing`, giữ nguyên elapsedMs để đi tiếp đúng chỗ đang
    // dở, không bắt đầu lại từ điểm đầu.
    const key = pathAnimKey(pathId, url);
    const existing = pathAnimRef.current.get(key);
    if (existing) {
      existing.playing = true;
      return;
    }
    const cumulative: number[] = [0];
    for (let i = 1; i < points.length; i++) {
      cumulative.push(cumulative[i - 1] + points[i].distanceTo(points[i - 1]));
    }
    const total = cumulative[cumulative.length - 1];
    if (total < 0.001) return;
    const PATH_SPEED = 1.5; // world unit/giây — tốc độ đi bộ demo, không cần chính xác tuyệt đối
    pathAnimRef.current.set(key, {
      playing: true,
      group,
      url,
      points,
      cumulative,
      total,
      elapsedMs: 0,
      duration: (total / PATH_SPEED) * 1000,
    });
  }
  // Bật/tắt TOÀN BỘ path đã gán đích (targetUrl + secondaryTargetUrls) — nối với nút Play animation/
  // Timeline ở component cha (ThreeDBuilderClient), không còn tự chạy ngay lúc Save như bản nháp cũ.
  // play=true: dựng curve Catmull-Rom (centripetal, cùng cách lấy mẫu dày với rebuildPathVisual để nhân
  // vật đi KHÔNG cắt góc ở chỗ bẻ cua) cho mỗi path có ÍT NHẤT 1 đích hợp lệ + còn nhân vật/camera thật
  // trong scene, rồi startPathAnimation CHO TỪNG walker (đích chính lẫn đích phụ, mỗi người 1 entry riêng
  // trong pathAnimRef — xem pathAnimKey). play=false: chỉ TẠM DỪNG (giữ nguyên elapsedMs) — xem pathAnimRef.
  function setPathPlaybackActive(play: boolean) {
    if (!play) {
      pathAnimRef.current.forEach((anim) => {
        anim.playing = false;
      });
      return;
    }
    pathsRef.current.forEach((path) => {
      if (path.points.length < 2) return;
      const allTargets = [path.targetUrl, ...path.secondaryTargetUrls].filter((u): u is string => !!u);
      for (const targetUrl of allTargets) {
        const group = findCharacterGroupByUrl(targetUrl) ?? findCameraGroup(targetUrl);
        if (!group) continue;
        const CURVE_SAMPLES_PER_SEGMENT = 16;
        const curve = new THREE.CatmullRomCurve3(path.points, false, "centripetal");
        const curvePoints = curve.getPoints((path.points.length - 1) * CURVE_SAMPLES_PER_SEGMENT);
        startPathAnimation(path.id, group, targetUrl, curvePoints);
      }
    });
  }
  // SỬA (phản hồi thật user: "có" — nối pill "Path walk" trên timeline với playhead, y hệt seekCharacterMotion
  // đã làm cho Motion) — ghim vị trí nhân vật/camera dọc theo path tại ĐÚNG phân số thời gian
  // timeInRangeS/durationS (durationS = độ rộng pill "Path walk" cha gửi xuống, KHÔNG dùng PATH_SPEED cố
  // định của startPathAnimation nữa — kéo pill dài/ngắn giờ chính là chỉnh tốc độ đi), kẹp t trong [0,1] —
  // trước start thì đứng ở điểm đầu path, sau end thì đứng ở điểm cuối (khác Motion: path không có "dáng
  // mặc định" để về, đứng yên tại 2 đầu path hợp lý hơn dạy lại). Dựng lại curve MỖI LẦN gọi (không cache
  // qua pathAnimRef) vì hàm này chạy độc lập hẳn với setPathPlaybackActive/updatePathAnimation — tránh 2 cơ
  // chế cùng đọc/ghi 1 entry gây xung đột trạng thái playing/elapsedMs.
  function seekPathMotion(characterUrl: string, timeInRangeS: number, durationS: number) {
    pathsRef.current.forEach((path) => {
      // SỬA (gán nhiều đích) — characterUrl có thể là đích CHÍNH HOẶC 1 trong các đích PHỤ của path này.
      const isTarget = path.targetUrl === characterUrl || path.secondaryTargetUrls.includes(characterUrl);
      if (!isTarget || path.points.length < 2) return;
      const group = findCharacterGroupByUrl(characterUrl) ?? findCameraGroup(characterUrl);
      if (!group) return;
      const CURVE_SAMPLES_PER_SEGMENT = 16;
      const curve = new THREE.CatmullRomCurve3(path.points, false, "centripetal");
      const curvePoints = curve.getPoints((path.points.length - 1) * CURVE_SAMPLES_PER_SEGMENT);
      const cumulative: number[] = [0];
      for (let i = 1; i < curvePoints.length; i++) {
        cumulative.push(cumulative[i - 1] + curvePoints[i].distanceTo(curvePoints[i - 1]));
      }
      const total = cumulative[cumulative.length - 1];
      if (total < 0.001) return;
      const t = durationS > 0 ? Math.max(0, Math.min(1, timeInRangeS / durationS)) : 0;
      const dist = t * total;
      let segIndex = 0;
      while (segIndex < cumulative.length - 2 && cumulative[segIndex + 1] < dist) segIndex++;
      const segStart = cumulative[segIndex];
      const segEnd = cumulative[segIndex + 1] ?? segStart;
      const segLen = segEnd - segStart;
      const segT = segLen > 0.0001 ? (dist - segStart) / segLen : 0;
      const p0 = curvePoints[segIndex];
      const p1 = curvePoints[segIndex + 1] ?? p0;
      const oldPos = group.position.clone();
      const oldRotY = group.rotation.y;
      group.position.lerpVectors(p0, p1, segT);
      const dir = new THREE.Vector3().subVectors(p1, p0);
      const facing = (group.userData.pathFacing as "path" | "original" | undefined) ?? "path";
      if (facing === "path" && dir.lengthSq() > 0.0001) group.rotation.y = Math.atan2(dir.x, dir.z);
      if (attachedGroupRef.current === group) attachTranslateHandle(group);
      reportTransform(group, characterUrl);
      propagateGroupMove(characterUrl, group, oldPos, false, oldRotY);
    });
  }
  // Chạy mỗi khung hình (gọi trong loop() render chính, truyền motionDelta giây — CÙNG delta dùng cho
  // AnimationMixer, không tạo Clock riêng) — nội suy vị trí từng path ĐANG playing dọc theo path theo
  // elapsedMs cộng dồn (không dùng mốc tuyệt đối performance.now(), để Dừng/Phát lại không cần tính bù
  // offset), quay mặt theo đúng hướng đang di chuyển; khi xong thì báo ngược vị trí cuối lên component cha
  // (giống hệt pattern reportTransform/onCharacterMove ở applyRingDrag) để không bị "giật" về chỗ cũ lúc
  // dựng lại mannequin lần sau, rồi xoá hẳn entry (Phát lại path đó sau này sẽ đi lại từ điểm đầu).
  function updatePathAnimation(deltaSeconds: number) {
    if (pathAnimRef.current.size === 0) return;
    // SỬA (gán nhiều đích) — key giờ là `${pathId}:${url}` (xem pathAnimKey), không còn là pathId trần —
    // .delete(key) bên dưới vẫn đúng vì chỉ cần khớp ĐÚNG key đã .set() lúc startPathAnimation.
    pathAnimRef.current.forEach((anim, key) => {
      if (!anim.playing) return;
      anim.elapsedMs += deltaSeconds * 1000;
      const t = Math.min(1, anim.elapsedMs / anim.duration);
      const dist = t * anim.total;
      let segIndex = 0;
      while (segIndex < anim.cumulative.length - 2 && anim.cumulative[segIndex + 1] < dist) segIndex++;
      const segStart = anim.cumulative[segIndex];
      const segEnd = anim.cumulative[segIndex + 1] ?? segStart;
      const segLen = segEnd - segStart;
      const segT = segLen > 0.0001 ? (dist - segStart) / segLen : 0;
      const p0 = anim.points[segIndex];
      const p1 = anim.points[segIndex + 1] ?? p0;
      const oldPos = anim.group.position.clone();
      const oldRotY = anim.group.rotation.y;
      anim.group.position.lerpVectors(p0, p1, segT);
      // "original" thì giữ NGUYÊN rotation trong suốt animation, không đụng tới (xem ghi chú gốc đã có ở
      // setPathFacing) — chỉ "path" mới tự xoay theo hướng di chuyển mỗi khung hình.
      const dir = new THREE.Vector3().subVectors(p1, p0);
      const facing = (anim.group.userData.pathFacing as "path" | "original" | undefined) ?? "path";
      if (facing === "path" && dir.lengthSq() > 0.0001) anim.group.rotation.y = Math.atan2(dir.x, dir.z);
      if (attachedGroupRef.current === anim.group) attachTranslateHandle(anim.group);
      propagateGroupMove(anim.url, anim.group, oldPos, /* report */ t >= 1, oldRotY);
      if (t >= 1) {
        pathAnimRef.current.delete(key);
        reportTransform(anim.group, anim.url);
        onCharacterElevate?.(anim.url, anim.group.position.y);
        if (onCharacterMove) {
          const nx = Math.min(1, Math.max(0, anim.group.position.x / 5 + 0.5));
          const depth = Math.min(5, Math.max(0, -anim.group.position.z));
          const ny = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
          onCharacterMove(anim.url, { x: nx, y: ny });
        }
      }
    });
  }
  function toggleFullscreen() {
    const el = wheelMountRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  function pickMannequinAt(clientX: number, clientY: number): THREE.Group | null {
    const mount = mountRef.current;
    const camera = cameraRef.current;
    const scene = sceneRef.current;
    if (!mount || !camera || !scene) return null;
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(mouse, camera);
    // SỬA (bug thật đo được 2026-12-24, đúng nguyên nhân user báo "đã gắn vào rồi không vào bảng thanh
    // trượt để chỉnh được") — scene.children.filter chỉ tìm CON TRỰC TIẾP của scene. Sau khi 1 đồ vật
    // (Props) được gắn vào xương nhân vật (bone.add — xem attachPropToCharacter/reapplyPropAttachments),
    // nó không còn là con trực tiếp của scene nữa mà lồng sâu trong hệ xương — scene.children.filter sẽ
    // KHÔNG BAO GIỜ tìm lại được nó, khiến mọi click sau đó chỉ tìm thấy nhân vật (hộp bao to hơn), không
    // bao giờ chọn lại được chính đồ vật đã gắn. Đổi sang scene.traverse để tìm xuyên mọi cấp lồng nhau —
    // cùng nguyên tắc đã áp dụng sửa findPropGroup.
    const mannequins: THREE.Group[] = [];
    scene.traverse((obj) => {
      if (obj.userData.isCharacterMannequin === true) mannequins.push(obj as THREE.Group);
    });
    // SỬA (lỗi thật phát hiện lúc test: bấm đúng giữa người vẫn không chọn được — intersectObjects đi
    // thẳng vào SkinnedMesh con bên trong trả về 0 trúng MỌI nơi) — SkinnedMesh.raycast của three.js
    // raycast theo hình dạng GỐC (bind pose) nhân với object.matrixWorld, KHÔNG áp dụng biến dạng
    // skinning thật (bone matrices) vào vị trí đỉnh, nên với rig có chuỗi scale Armature/Scene lồng
    // nhau (model .glb này) toạ độ kiểm tra bị thu nhỏ sai lệch hoàn toàn so với hình thật hiển thị —
    // không bao giờ trúng. Đổi sang kiểm tra ray cắt hộp bao (Box3.setFromObject, tính đúng theo hình
    // hiển thị thật) thay vì raycast trực tiếp vào mesh.
    // SỬA (phản hồi thật user: "bắt chuột hay bị bắt lộn giữa các vật thể" — vd nhân vật ngồi TRÊN xe, 2
    // hộp bao chồng lấn nhau) — root cause: vòng lặp CŨ chỉ so sánh KHOẢNG CÁCH điểm giao cắt gần nhất
    // (closestDist), mà hộp bao chỉ là XẤP XỈ hình chữ nhật (không phải hình khối thật), nên khi 1 vật to
    // (vd xe, HORIZONTAL_HIT_SCALE=1 không thu hẹp) chồng lấn 1 vật nhỏ hơn ở bên trong/trên nó (vd người
    // ngồi, đã bị thu hẹp 0.3), mặt TRƯỚC của hộp to đôi khi lại gần tia hơn mặt trước của hộp nhỏ dù mắt
    // thường thấy vật nhỏ mới là thứ đang ở "phía trước" thật — bấm trúng người lại chọn nhầm xe. Đổi chiến
    // lược: thu thập MỌI vật có tia cắt trúng hộp, ưu tiên chọn hộp có THỂ TÍCH NHỎ NHẤT (mục tiêu càng cụ
    // thể/càng khít càng được ưu tiên hơn vật to bao quanh nó) — chỉ dùng khoảng cách làm tiêu chí phụ khi
    // thể tích bằng nhau (hiếm khi xảy ra).
    let closest: THREE.Group | null = null;
    let closestDist = Infinity;
    let closestVolume = Infinity;
    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    for (const group of mannequins) {
      box.setFromObject(group);
      // SỬA (phản hồi thật user: "bỏ chọn đang rộng quá, phải bỏ chọn rất xa mới được" — Box3 bao quanh
      // CẢ sải tay T-pose (dang ngang rất rộng), nên bấm vào khoảng TRỐNG giữa 2 cánh tay (không chạm
      // thân người thật) vẫn tính là "trúng nhân vật" (chặn mất bỏ chọn, phải bấm hẳn ra ngoài tầm sải
      // tay mới tính là bấm chỗ trống). Thu hẹp bề ngang (x/z, world-space, không phụ thuộc hướng xoay)
      // quanh ĐÚNG tâm hộp — giữ nguyên chiều cao (y) để vẫn bấm trúng từ đầu tới chân bình thường, chỉ
      // loại bớt phần "cánh tay dang rộng" vốn không phải phần thân nhìn thấy dày đặc.
      box.getCenter(center);
      box.getSize(size);
      // SỬA LẦN 2 (phản hồi thật user: "rút khoảng bỏ chọn nhỏ hơn nữa" — giảm tiếp 0.5 -> 0.3, sát thân
      // người hơn nữa, bỏ chọn dễ hơn hẳn chỉ cần bấm ra khỏi vùng thân/chân, không cần ra hẳn ngoài vai).
      // SỬA (phản hồi thật user: "độ bắt chuột của camera khó" — thu hẹp 0.3 này tính cho sải tay T-pose
      // RỘNG của nhân vật; vật thể camera (isCameraObject, dùng CHUNG hệ pickMannequinAt) vốn đã là 1
      // khung wireframe nhỏ/mỏng sẵn, thu hẹp thêm lần nữa làm vùng bắt còn lại quá mảnh, rất khó bấm
      // trúng — bỏ qua bước thu hẹp này, giữ nguyên bounding box thật cho riêng camera.
      // SỬA (phản hồi thật user: "kiểm tra độ bắt chuột các đồ vật trong lưới 3D không tốt" — lỗi thật
      // phát hiện lúc test "Place on object": bàn/ghế dùng CHUNG group isCharacterMannequin với nhân vật
      // người nên cũng bị thu hẹp 0.3 này — nhưng đồ vật (rawScale=true, xem PositionedCharacter.rawScale)
      // không có sải tay T-pose rộng, bị thu hẹp mất 70% bề ngang làm bấm trúng cực khó, phải canh gần
      // đúng 1 pixel chính giữa mới chọn được) — chỉ áp thu hẹp này cho nhân vật người thật, giữ nguyên
      // bounding box thật cho đồ vật Props và camera.
      const HORIZONTAL_HIT_SCALE = group.userData.isCameraObject === true || group.userData.rawScale === true ? 1 : 0.3;
      box.min.x = center.x - (size.x * HORIZONTAL_HIT_SCALE) / 2;
      box.max.x = center.x + (size.x * HORIZONTAL_HIT_SCALE) / 2;
      box.min.z = center.z - (size.z * HORIZONTAL_HIT_SCALE) / 2;
      box.max.z = center.z + (size.z * HORIZONTAL_HIT_SCALE) / 2;
      if (raycasterRef.current.ray.intersectBox(box, point)) {
        const dist = raycasterRef.current.ray.origin.distanceTo(point);
        const volume = Math.max(0, size.x * HORIZONTAL_HIT_SCALE) * Math.max(0, size.y) * Math.max(0, size.z * HORIZONTAL_HIT_SCALE);
        if (volume < closestVolume || (volume === closestVolume && dist < closestDist)) {
          closestVolume = volume;
          closestDist = dist;
          closest = group;
        }
      }
    }
    return closest;
  }

  // Raycast riêng cho 3 vòng cung xoay tự vẽ (xem buildAxisRotateHandle) — tách khỏi pickMannequinAt vì
  // đây là object hoàn toàn khác (không phải nhân vật). Trả về trục bị bấm trúng (hoặc null nếu không
  // trúng ring nào) — SỬA (phản hồi thật user, gửi ảnh mẫu "Edit Pose": thêm 2 trục X/Z) — giờ phải
  // phân biệt bấm trúng ĐÚNG ring nào trong 3 ring, không còn là boolean đơn giản như trước.
  // SỬA (phản hồi thật user: "tách cho khối cầu ra 1 camera riêng biệt") — raycast giờ chạy trong mini-
  // scene RIÊNG (gizmoRingSceneRef/gizmoRingCameraRef), toạ độ chuột quy đổi theo rect của khung canvas
  // NHỎ (gizmoRingMountRef), không phải khung 3D lớn nữa.
  // SỬA (phản hồi thật user, test trên điện thoại thật: "lưới hình cầu rất khó bám chuột, băt chuôt khó
  // và không chính xác") — thay vì raycast thẳng vào mesh ống (rất mảnh, dễ trượt) rồi trả về trục ĐẦU
  // TIÊN trúng theo thứ tự mảng x→y→z (sai trục khi 2 vòng ở gần nhau), hàm này tính khoảng cách từ tia
  // chuột tới đường tròn thật của từng trục (không phụ thuộc độ dày ống vẽ), rồi chọn trục GẦN NHẤT —
  // luôn đúng trục user định bấm, không còn lệ thuộc thứ tự kiểm tra.
  // SỬA (phản hồi thật user: "di chuột có khi đè lên vòng mà không bắt, di ra ngoài lại bắt" — cách tính
  // CŨ dùng giao tia 3D với mặt phẳng chứa vòng tròn rồi so bán kính; với vòng nhìn gần NGHIÊNG CẠNH
  // (vòng đỏ, mặt phẳng gần song song hướng nhìn — xem ảnh user chụp: vòng đỏ dẹt lại thành elip hẹp),
  // phép chia cho localDir.y gần 0 khiến kết quả cực kỳ NHẠY — chuột xê dịch vài pixel làm khoảng cách
  // tính ra nhảy vọt, sai lệch hẳn so với vị trí mắt nhìn thấy trên màn hình. Đổi hẳn sang so khoảng cách
  // TRÊN MÀN HÌNH (pixel): lấy mẫu nhiều điểm quanh đường tròn, chiếu từng điểm qua camera ra toạ độ màn
  // hình y hệt cách render, rồi so trực tiếp với vị trí chuột — luôn ổn định bất kể góc nhìn vòng tròn
  // thế nào, vì không còn phép chia số nhỏ nào cả, và đúng với cái mắt người dùng nhìn thấy.
  const RING_HIT_SAMPLES = 48;
  // SỬA (phản hồi thật user: "có khi di đè lên mà không bắt, có khi di qua mới bắt" — ngưỡng cũ 18px tuy
  // đã tính đúng theo khoảng cách màn hình, nhưng vẫn là 1 NGƯỠNG CỐ ĐỊNH DUY NHẤT: chuột đứng sát rìa
  // ngưỡng (ví dụ cách 17-19px) có thể liên tục bật/tắt trạng thái hover qua lại giữa các khung hình do
  // sai số làm tròn pixel nhỏ — cảm giác giống "đè lên không bắt". Thêm độ trễ (hysteresis) kiểu 2 ngưỡng:
  // ngưỡng ĐỂ BẮT ĐẦU bắt trúng nhỏ hơn (RING_HIT_ENTER), ngưỡng để DUY TRÌ hover khi đã trúng rồi thì
  // rộng hơn hẳn (RING_HIT_STAY) — một khi đã tô vàng 1 vòng, chuột phải đi ra khá xa mới nhả, không còn
  // nhấp nháy ở biên nữa.
  // SỬA LẦN 2 (phản hồi thật user: "ra ngoài mới vàng, không cố định" — hướng lệch NGẪU NHIÊN theo chiều
  // chuột đang di, không lệch cố định 1 phía) — đúng kiểu rê chuột NHANH: trình duyệt không gửi MỌI pixel
  // chuột đi qua, chỉ gửi vài điểm rời rạc mỗi khung hình (~16ms/lần), nên có lúc toạ độ mẫu "nhảy" qua
  // khỏi dải mỏng của vòng tròn, không có điểm mẫu nào rơi đúng vào đó — hướng lệch vì vậy ngẫu nhiên theo
  // hướng rê. Nới rộng thêm ngưỡng VÀ xử lý luôn các điểm trung gian trình duyệt gộp lại
  // (getCoalescedEvents, xem handlePointerMove) để không bỏ sót khi rê nhanh.
  // SỬA LẦN 3 (lỗi thật phát hiện lúc test sau khi đổi sang 1 vòng tròn 3 cung màu: vùng bắt lan tới gần
  // SÁT TÂM, trông như hình quạt, không còn là dải mỏng quanh viền) — nguyên nhân: ngưỡng 28/40px ở trên
  // được chỉnh cho thiết kế CŨ (nhìn có vẻ to hơn), còn bán kính MÀN HÌNH thật của vòng mới chỉ khoảng
  // 55px — TÍNH RA từ đúng thông số camera gizmo (không đoán): bán kính hiển thị (px) = (SIZE/2) /
  // (GIZMO_DIST·tan(fov/2)) × RADIUS = (160/2) / (1.7·tan(23°)) × 0.5 ≈ 80/0.7216 × 0.5 ≈ 55.4px — ngưỡng
  // 40px xấp xỉ 72% bán kính đó nên vùng bắt gần như phủ kín tới tâm. Đổi lại còn ~20-33% bán kính, vẫn đủ
  // rộng để dễ bắt nhưng không lấn sâu vào trong.
  // SỬA LẦN 4 (phản hồi thật user: "nhìn thấy rõ nhưng bấm/rê đúng vị trí vẫn không bắt" ở vòng cyan — test
  // lại bằng toạ độ CHÍNH XÁC TUYỆT ĐỐI xác nhận thuật toán đúng, nghi do tay bấm thật lệch vài pixel so
  // với đường cong hơn mắt nhìn) — nới nhẹ lại ngưỡng (12/18 → 16/24px, ~29%/44% bán kính 55px, vẫn chừa
  // khoảng trống rõ rệt với tâm, không tái phát lỗi hình quạt ở LẦN 3).
  // SỬA LẦN 5 (phản hồi thật user: "làm nét to bằng nhân vật" — tubeRadius tăng 0.12→0.3×radius, nửa độ
  // dày hiển thị giờ ≈16.6px — TÍNH RA, không đoán — nới ngưỡng theo đúng độ dày mới để vùng bắt luôn phủ
  // kín phần nhìn thấy được của nét vẽ, không còn chỗ nào "nhìn thấy nét mà không bắt được".
  // SỬA LẦN 6 (phản hồi thật user: "rút ngắn khoảng cách bắt chuột xuống" — sau khi tay cầm di chuyển +
  // vòng xoay dùng chung 1 độ cao (ngang hông) và nét vòng đã mỏng lại nhiều (0.3 → 0.0175×radius), ngưỡng
  // 20/28px cũ rộng hơn hẳn nhu cầu thật, dễ lấn vào vùng của tay cầm di chuyển ngay bên cạnh — giảm về
  // 12/18px (gần mức LẦN 4 trước khi nới cho nét dày), vẫn đủ rộng để dễ bắt nhưng sát viền nét vẽ hơn hẳn.
  // SỬA LẦN 7 (phản hồi thật user: "độ bắt chuột đang rộng quá, thu nhỏ lại" — giờ gizmo đã tách hẳn 2 nút
  // Di chuyển/Xoay riêng (không còn chồng lấn tay cầm dịch chuyển trong cùng khung hình), không cần ngưỡng
  // rộng để tránh lấn nhau nữa — giảm tiếp 12/18 -> 7/10px, sát viền nét vẽ (nét giờ cũng đã mỏng còn
  // 0.01×radius, xem RING_TUBE_RADIUS_RATIO).
  const RING_HIT_ENTER_PX = 7;
  const RING_HIT_STAY_PX = 10;
  function distanceScreenToRingCurve(
    ring: THREE.Group,
    camera: THREE.PerspectiveCamera,
    rect: DOMRect,
    clientX: number,
    clientY: number
  ): number | null {
    const radius = ring.userData.radius as number;
    // SỬA (phản hồi thật user, đổi sang 3 CUNG 120° thay vì 3 vòng tròn đầy 360°) — chỉ lấy mẫu trong
    // ĐÚNG khoảng góc của cung này (startAngle..endAngle, lưu ở buildArcRing), không quét hết 360° nữa —
    // nếu không sẽ tính nhầm khoảng cách tới phần vòng tròn KHÔNG CÓ hình vẽ thật (thuộc cung màu khác).
    const startAngle = ring.userData.startAngle as number;
    const endAngle = ring.userData.endAngle as number;
    const local = new THREE.Vector3();
    const world = new THREE.Vector3();
    let minDist: number | null = null;
    for (let i = 0; i < RING_HIT_SAMPLES; i++) {
      const t = startAngle + ((endAngle - startAngle) * i) / (RING_HIT_SAMPLES - 1);
      local.set(Math.cos(t) * radius, 0, Math.sin(t) * radius);
      world.copy(local).applyMatrix4(ring.matrixWorld).project(camera);
      if (world.z < -1 || world.z > 1) continue; // điểm nằm ngoài sau/trước camera — bỏ qua
      const px = ((world.x + 1) / 2) * rect.width + rect.left;
      const py = ((1 - world.y) / 2) * rect.height + rect.top;
      const d = Math.hypot(px - clientX, py - clientY);
      if (minDist === null || d < minDist) minDist = d;
    }
    return minDist;
  }
  function pickGizmoRingAt(clientX: number, clientY: number): "x" | "y" | "z" | null {
    const mount = gizmoRingMountRef.current;
    const camera = gizmoRingCameraRef.current;
    if (!mount || !camera) return null;
    const rect = mount.getBoundingClientRect();
    // SỬA (lỗi thật phát hiện lúc test: bấm vào NHÂN VẬT không chọn được nữa, mọi cú bấm đều rơi vào
    // nhánh ring) — khi khối cầu đang ẩn (gizmoRingWrapRef display:none, trước khi chọn nhân vật lần nào),
    // getBoundingClientRect() của canvas mini (con của div ẩn) trả về TOÀN SỐ 0 — chặn sớm khi rect rỗng
    // (khối cầu đang ẩn) — chắc chắn không trúng ring nào.
    if (rect.width === 0 || rect.height === 0) return null;
    const rings: ["x" | "y" | "z", THREE.Group | null][] = [
      ["x", pitchRingRef.current],
      ["y", rotateRingRef.current],
      ["z", rollRingRef.current],
    ];
    const currentAxis = hoveredRingAxisRef.current;
    // SỬA LẦN 5 (phản hồi thật user: "2 vấn đề: 1 di chuột vào gần nhân vật mới sáng, 2 di chuột trên
    // đoạn màu xanh lá nhưng gần đường xanh dương thì xanh dương lại sáng, di thêm 1 tý nữa xanh lá mới
    // sáng" — bản trước áp 2 NGƯỠNG LOẠI TRỪ riêng biệt: trục ĐANG hover dùng ngưỡng rộng 24px để coi là
    // "còn trúng", trục KHÁC phải lọt vào đúng 16px mới được TÍNH (nếu không lọt thì bị loại thẳng ngay
    // từ vòng xét, dù có thể đang GẦN HƠN trục cũ) — đúng vùng ranh giới 2 cung màu kề nhau (vd xanh
    // lá/xanh dương), nếu trục MỚI cách 17-23px (ngoài 16 nhưng trong 24) thì bị loại hẳn, còn trục ĐANG
    // hover vẫn thắng mặc định dù xa hơn thật — tạo "vùng chết" lệch hẳn về phía trục cũ, đúng y hệt hiện
    // tượng user mô tả. Đổi sang 1 NGƯỠNG LOẠI TRỪ DUY NHẤT dùng chung cho mọi trục (RING_HIT_STAY_PX,
    // rộng — không trục nào bị loại oan), rồi mới cộng thêm chút ưu tiên (hysteresis bonus, chỉ ảnh hưởng
    // lúc SO SÁNH ai gần hơn, không ảnh hưởng việc có được TÍNH hay không) cho trục đang hover — trục khác
    // gần hơn rõ rệt vẫn luôn thắng đúng như vị trí chuột thật.
    const HYSTERESIS_BONUS_PX = RING_HIT_STAY_PX - RING_HIT_ENTER_PX;
    let best: "x" | "y" | "z" | null = null;
    let bestEffectiveDist = Infinity;
    for (const [axis, ring] of rings) {
      if (!ring) continue;
      const dist = distanceScreenToRingCurve(ring, camera, rect, clientX, clientY);
      if (dist === null || dist >= RING_HIT_STAY_PX) continue; // ngưỡng loại trừ DUY NHẤT, chung cho mọi trục
      const effectiveDist = axis === currentAxis ? dist - HYSTERESIS_BONUS_PX : dist;
      if (effectiveDist < bestEffectiveDist) {
        bestEffectiveDist = effectiveDist;
        best = axis;
      }
    }
    return best;
  }
  // SỬA LẦN 3 (phản hồi thật user, gửi ảnh mẫu Blender: "khi chuột chỏ vào nửa đường tròn nào thì nửa đó
  // tạo thành 1 đường tròn và sáng hơn bình thường xoay quanh tâm có bán kính r, các nửa đường tròn khác
  // ẩn đi" — y hệt gizmo xoay thật của Blender: hover 1 trục thì trục đó PHỒNG thành vòng tròn đầy 360°
  // làm "đường dẫn" rõ ràng để kéo chính xác, 2 trục còn lại ẩn hẳn cho đỡ rối) — khác bản LẦN 2 trước
  // (chỉ đổi màu, giữ nguyên hình dạng nửa vòng cố định) — giờ gọi setRingArcRange để đổi THẬT hình dạng
  // hình học: hover vào → (0, 2π) tức vòng tròn đầy; hover ra → trả về đúng baseStart/baseEnd (nửa vòng
  // ban đầu, xem nơi tạo ring). syncGizmoVisibility (chạy mỗi khung hình) cũng phải tôn trọng hover này —
  // không thì logic "không kéo gì thì hiện đủ cả 3" ở đó sẽ ghi đè lại visible=true ngay khung hình kế.
  const RING_COLORS: Record<"x" | "y" | "z", number> = { x: 0xef4444, y: 0x22d3ee, z: 0x22c55e };
  // SỬA (phản hồi thật user: "khi bấm chọn thì đường tròn đó vẫn giữ nguyên màu đó nhưng màu sáng hơn,
  // không đổi hẳn sang màu vàng" — bỏ hẳn RING_HOVER_COLOR DÙNG CHUNG (1 màu vàng áp cho cả 3 trục) —
  // thay bằng hàm pha màu gốc của ĐÚNG trục đó về phía trắng (lerp), giữ nguyên sắc (hue), chỉ sáng hơn.
  const RING_HOVER_LIGHTEN = 0.55; // 0 = giữ nguyên màu gốc, 1 = trắng hoàn toàn
  function brightenColor(hex: number): THREE.Color {
    return new THREE.Color(hex).lerp(new THREE.Color(0xffffff), RING_HOVER_LIGHTEN);
  }
  function updateRingHover(axis: "x" | "y" | "z" | null) {
    if (hoveredRingAxisRef.current === axis) return;
    hoveredRingAxisRef.current = axis;
    const rings: ["x" | "y" | "z", THREE.Group | null][] = [
      ["x", pitchRingRef.current],
      ["y", rotateRingRef.current],
      ["z", rollRingRef.current],
    ];
    for (const [a, ring] of rings) {
      if (!ring) continue;
      const mesh = ring.children[0] as THREE.Mesh | undefined;
      const mat = mesh?.material as THREE.MeshBasicMaterial | undefined;
      if (axis === null) {
        mat?.color.setHex(RING_COLORS[a]);
        setRingArcRange(ring, ring.userData.baseStart as number, ring.userData.baseEnd as number);
      } else if (a === axis) {
        mat?.color.copy(brightenColor(RING_COLORS[a]));
        setRingArcRange(ring, 0, Math.PI * 2);
      }
    }
  }

  // SỬA (phản hồi thật user: "bỏ nút Di chuyển/Xoay, hiện luôn cả tay cầm dịch chuyển lẫn vòng xoay cùng
  // lúc khi chọn nhân vật, hover bên nào thì ẩn bớt bên kia cho đỡ rối" — gọi mỗi khung hình (trong loop()
  // của renderer CHÍNH, nơi TransformControls thật sự render) để đồng bộ hiện/ẩn 2 bộ tay cầm.
  // SỬA LẦN 2 (phản hồi thật user: "hiện tại chỉ cần chỉ chuột vào là ẩn luôn, muốn phải NHẤN GIỮ chuột
  // (đang kéo thật) thì mới ẩn, chỉ rê chuột qua chưa bấm thì vẫn hiện đủ cả 2 bộ") — đổi điều kiện từ
  // "đang HOVER" sang "đang KÉO THẬT": ringAxis giờ chỉ khác null khi ringDragRef.current.dragging === true
  // (đặt bởi beginRingDrag lúc pointerdown trúng ring, xem handlePointerDown/handlePointerMove), tcAxis chỉ
  // khác null khi tc.dragging === true (cờ nội bộ TransformControls tự bật khi đang kéo thật, đứng yên lúc
  // chỉ hover qua) — màu vàng tô hover (updateRingHover, xem handlePointerMove) vẫn giữ nguyên chạy ngay
  // lúc hover như cũ, chỉ có phần ẨN/HIỆN này đổi sang yêu cầu kéo thật.
  function syncGizmoVisibility() {
    const tc = transformControlsRef.current;
    const ringAxis = ringDragRef.current.dragging ? ringDragRef.current.axis : null;
    const tcAxis = tc?.dragging ? (tc.axis ?? null) : null;
    const scaleAxis = scaleDragRef.current.dragging ? scaleDragRef.current.axis : null;
    // SỬA (áp dụng ĐÚNG quy tắc ưu tiên loại trừ lẫn nhau giữa ring/tc/scale: "tc.dragging" chỉ tính khi
    // đang KÉO THẬT, không phải chỉ hover) — đang kéo 1 trong 3 thì ẩn HẲN 2 bộ còn lại, chỉ hiện đúng
    // cái đang kéo — không kéo gì cả thì hiện đủ cả cùng lúc.
    const anyDragging = ringAxis || tcAxis || scaleAxis;
    // SỬA (phản hồi thật user: "khi ô hiển thị Exit camera thì không hiển thị xoay") — đang xem xuyên qua
    // ĐÚNG camera đang chọn (group === cameraViewActiveRef.current): tay cầm dịch chuyển (TransformControls)
    // cũng bị suy biến y hệt vòng xoay (xem loop() ở trên) vì nó cũng đặt tại group.position ~ trùng vị trí
    // camera chính đang đứng — ẩn nốt để tránh hình méo/trôi giữa khung hình.
    const viewingSelf = !!attachedGroupRef.current && cameraViewActiveRef.current === attachedGroupRef.current;
    // SỬA (phản hồi thật user: "chọn động tác thì tay kéo tắt đi") — ẩn gizmo thêm 1 trường hợp nữa: nhân
    // vật đang chọn vừa được gán 1 động tác (gizmoSuppressedRef, xem khai báo + setCharacterMotion) — gộp
    // chung điều kiện với viewingSelf (cùng là "ẩn hẳn, không phụ thuộc đang kéo gì").
    const hideForMotion = gizmoSuppressedRef.current;
    // SỬA (phản hồi thật user, gửi ảnh mẫu Blender: hover 1 trục thì 2 trục còn lại ẩn NGAY, không cần
    // đợi kéo thật) — hàm này chạy mỗi khung hình nên phải đọc lại hoveredRingAxisRef mỗi lần, không thì
    // sẽ ghi đè mất trạng thái ẩn mà updateRingHover vừa set (updateRingHover chỉ chạy 1 lần lúc đổi
    // hover, không chạy lại mỗi khung hình như hàm này).
    const hoverAxis = hoveredRingAxisRef.current;
    // SỬA (phản hồi thật user, gửi ảnh mẫu 2 nút "Di chuyển"/"Xoay" — xem khai báo gizmoModeRef) — gate
    // thêm 1 lớp NỮA theo mode đang chọn, phía TRƯỚC mọi điều kiện hover/dragging cũ: "rotate" thì ẩn hẳn
    // tay cầm dịch chuyển + khối scale (dù không dragging/hover gì); "move" thì ẩn hẳn vòng xoay.
    const rotateMode = gizmoModeRef.current === "rotate";
    const moveMode = gizmoModeRef.current === "move";
    // SỬA (phản hồi thật user: "sẽ không hoạt động cơ mà" — xác nhận đây là hành vi ĐÚNG như mong muốn, xem
    // khai báo gizmoSuppressedRef: ẩn CẢ 3 bộ tay cầm (dịch chuyển/xoay/scale) lúc đang "chỉnh dáng tay" là
    // CHỦ Ý, tránh đè lên quả cầu tay cầm IK quanh thân trên — một lần sửa trước đã HIỂU NHẦM đây là lỗi và
    // miễn trừ riêng vòng xoay, revert lại đúng hành vi gốc, không còn ngoại lệ nào cho rotate nữa.
    const rings: ["x" | "y" | "z", THREE.Group | null][] = [
      ["x", pitchRingRef.current],
      ["y", rotateRingRef.current],
      ["z", rollRingRef.current],
    ];
    for (const [a, ring] of rings) {
      if (!ring) continue;
      ring.visible =
        !rotateMode || viewingSelf || hideForMotion ? false : anyDragging ? a === ringAxis : hoverAxis ? a === hoverAxis : true;
    }
    if (tc) {
      if (!moveMode || viewingSelf || hideForMotion || (anyDragging && !tcAxis)) {
        tc.showX = false;
        tc.showY = false;
        tc.showZ = false;
      } else {
        tc.showX = tcAxis ? tcAxis.includes("X") : true;
        tc.showY = tcAxis ? tcAxis.includes("Y") : true;
        tc.showZ = tcAxis ? tcAxis.includes("Z") : true;
      }
    }
    // tc.enabled điều khiển cả raycast/kéo nội bộ của TransformControls (không chỉ hiển thị) — đặt ở đây
    // (chạy mỗi khung hình) để tự tắt ngay khi đổi sang "rotate", không cần chờ người dùng bấm lại.
    // SỬA (phản hồi thật user, gửi ảnh mẫu tay cầm dịch chuyển Blender: ô vuông scale giờ gắn vào cùng
    // group di chuyển) — thêm "&& !scaleAxis": nếu không, hàm này ghi đè lại enabled=true mỗi khung hình
    // NGAY TRONG LÚC đang kéo scale (vì vẫn ở mode "move"), đè mất tc.enabled=false đã tắt tạm lúc
    // beginScaleDrag (handlePointerDown) — TransformControls tự raycast tranh chấp lại ngay giữa chừng.
    if (tc) tc.enabled = moveMode && !viewingSelf && !hideForMotion && !!attachedGroupRef.current && !scaleAxis;
    // SỬA (phản hồi thật user, gửi ảnh mẫu tay cầm dịch chuyển Blender: "không được có hình khối điều
    // chỉnh kích thước camera" — vật thể camera không có khái niệm "scale" như nhân vật/đồ vật) — cùng đi
    // theo tay cầm dịch chuyển, ẩn trên camera.
    const moveMidHandles = moveMidHandlesRef.current;
    if (moveMidHandles) {
      moveMidHandles.visible =
        moveMode && !!attachedGroupRef.current && attachedGroupRef.current.userData.isCameraObject !== true && !hideForMotion && !viewingSelf;
      for (const child of moveMidHandles.children) {
        const a = child.userData.axis as "x" | "y" | "z" | undefined;
        child.visible = anyDragging && a ? a === scaleAxis || a === tcAxis?.toLowerCase() : true;
      }
    }
    // SỬA (phản hồi thật user: "tay kéo path khi chọn trục các trục còn lại chưa ẩn đi" — bên nhân vật
    // (tc ở trên) đang kéo 1 trục thì 2 trục còn lại ẩn hẳn (showX/showY/showZ theo tcAxis, kiểu Blender),
    // nhưng tay kéo di chuyển path (pathMoveControls) chưa có logic tương đương — áp y hệt pattern đó.
    const pmc = pathMoveControlsRef.current;
    if (pmc) {
      const pmcAxis = pmc.dragging ? pmc.axis : null;
      pmc.showX = pmcAxis ? pmcAxis.includes("X") : true;
      pmc.showY = pmcAxis ? pmcAxis.includes("Y") : true;
      pmc.showZ = pmcAxis ? pmcAxis.includes("Z") : true;
    }
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel thông số nhân vật kiểu TopView: "Transform > Position/
  // Rotation/Scale") — báo toạ độ world/radian/scale THẬT của 1 group lên component cha qua
  // onCharacterTransform, để panel "Transform" hiện đúng số LIVE theo đúng gizmo đang làm. Gọi ở 3 chỗ:
  // ngay sau khi dựng/cập nhật group trong effect "Dựng lại mannequin" (cho nhân vật đang được chọn), và
  // mỗi khung kéo gizmo dịch chuyển (objectChange) hoặc xoay (applyRingDrag).
  function reportTransform(group: THREE.Group, url: string) {
    // SỬA (phản hồi thật user, panel camera đầy đủ) — camera dùng CHUNG hệ thống chọn/kéo với nhân vật
    // (xem isCameraObject) nên nhiều chỗ gọi reportTransform() generic như cũ — tách riêng nhánh báo đúng
    // kiểu dữ liệu camera (Transform + Lens + Look-at) thay vì onCharacterTransform (chỉ có Position/
    // Rotation/Scale, không có khái niệm Lens/Look-at).
    if (group.userData.isCameraObject === true) {
      reportCameraTransform(group);
      return;
    }
    if (!onCharacterTransform) return;
    onCharacterTransform(url, {
      worldX: group.position.x,
      worldY: group.position.y,
      worldZ: group.position.z,
      rotationX: group.rotation.x,
      rotationY: group.rotation.y,
      rotationZ: group.rotation.z,
      scaleX: group.scale.x,
      scaleY: group.scale.y,
      scaleZ: group.scale.z,
      pathFacing: (group.userData.pathFacing as "path" | "original" | undefined) ?? "path",
      pathLocked: (group.userData.pathLocked as boolean | undefined) ?? true,
    });
  }
  // SỬA (phản hồi thật user: "khi kéo nhân vật nam, nhân vật nữ trong thế ngồi bị nhảy lên" — xem ghi chú
  // đầy đủ ở transformControls "dragging-changed") — gộp lại đúng 3 lời gọi state cha (onCharacterElevate/
  // reportTransform/onCharacterMove) từng bị LẶP 3 NƠI khác nhau trong objectChange (nhân vật chính +
  // thành viên nhóm) thành 1 hàm dùng chung, để chỉ gọi đúng 1 LẦN lúc buông chuột (dragging-changed,
  // value=false) thay vì mỗi khung hình trong lúc kéo — tránh kích hoạt effect "Dựng lại mannequin" liên
  // tục gây "nhảy" dáng tạm thời cho CÁC nhân vật khác trong cảnh.
  function reportCharacterOrCameraMove(id: string, group: THREE.Group) {
    onCharacterElevate?.(id, group.position.y);
    reportTransform(group, id);
    if (!onCharacterMove) return;
    const x = Math.min(1, Math.max(0, group.position.x / 5 + 0.5));
    const depth = Math.min(5, Math.max(0, -group.position.z));
    const y = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
    onCharacterMove(id, { x, y });
  }
  // Báo Position (= centroid hiện tại)/Rotation/Scale lũy kế của path lên panel "Transform" bên cha — gọi
  // sau MỌI thao tác đổi hình path (move/scale drag, setPathTransform gõ số, selectWholePath lúc vừa
  // chọn) để panel luôn khớp số LIVE, cùng tinh thần reportTransform/reportCameraTransform ở trên.
  function reportPathTransform(id: string) {
    if (!onPathTransformChange || id !== selectedPathIdRef.current) return;
    const path = pathsRef.current.get(id);
    if (!path) return;
    const c = pathCentroid(id);
    const t = path.transform;
    onPathTransformChange({
      positionX: c.x,
      positionY: c.y,
      positionZ: c.z,
      rotationX: t.rotationX,
      rotationY: t.rotationY,
      rotationZ: t.rotationZ,
      scaleX: t.scaleX,
      scaleY: t.scaleY,
      scaleZ: t.scaleZ,
    });
  }

  const DEFAULT_FOCAL_MM = 35;
  const CAMERA_SENSOR_HEIGHT_MM = 24; // quy ước full-frame 35mm, dùng để quy đổi tiêu cự -> FOV dọc

  function reportCameraTransform(group: THREE.Group) {
    if (!onCameraTransform) return;
    const id = group.userData.characterUrl as string;
    const lookAt = group.userData.lookAt as THREE.Vector3 | undefined;
    onCameraTransform(id, {
      worldX: group.position.x,
      worldY: group.position.y,
      worldZ: group.position.z,
      rotationXDeg: THREE.MathUtils.radToDeg(group.rotation.x),
      rotationYDeg: THREE.MathUtils.radToDeg(group.rotation.y),
      rotationZDeg: THREE.MathUtils.radToDeg(group.rotation.z),
      focalLengthMm: (group.userData.focalLengthMm as number) ?? DEFAULT_FOCAL_MM,
      aspect: (group.userData.aspect as number) ?? 16 / 9,
      hasLookAt: !!lookAt,
      lookAtX: lookAt?.x ?? 0,
      lookAtY: lookAt?.y ?? 0,
      lookAtZ: lookAt?.z ?? 0,
      lookAtTargetUrl: (group.userData.lookAtTargetUrl as string | undefined) ?? null,
      pathFacing: (group.userData.pathFacing as "path" | "original" | undefined) ?? "path",
      pathLocked: (group.userData.pathLocked as boolean | undefined) ?? true,
    });
  }

  function findCameraGroup(id: string): THREE.Group | undefined {
    return sceneRef.current?.children.find(
      (c) => c.userData.isCameraObject === true && c.userData.characterUrl === id
    ) as THREE.Group | undefined;
  }

  // SỬA (phản hồi thật user: "gộp nhân vật" giờ phải cho gộp CẢ camera, không chỉ nhân vật với nhân vật —
  // xem toggleGroupMember/leaveGroup mới ở ThreeDBuilderClient.tsx) — nhân vật lưu groupId trong state cha
  // (characters[].groupId, đọc qua charactersRef), còn camera không có mảng state riêng ở cha nên lưu
  // THẲNG trong group.userData.groupId (camera tự quản lý toàn bộ transform kiểu này, xem lookAtTargetUrl
  // cùng cơ chế) — 2 hàm dưới đây ĐỌC GỘP cả 2 nguồn, dùng chung 1 namespace id (characterUrl/cameraList.id)
  // y hệt mọi chỗ findCharacterGroupByUrl(id) ?? findCameraGroup(id) khác trong file này.
  function getGroupId(id: string): string | undefined {
    const fromChar = charactersRef.current.find((c) => c.url === id)?.groupId;
    if (fromChar) return fromChar;
    return (findCameraGroup(id)?.userData.groupId as string | undefined) ?? undefined;
  }
  function getGroupMemberIds(groupId: string, excludeId: string): string[] {
    const charIds = charactersRef.current.filter((c) => c.groupId === groupId && c.url !== excludeId).map((c) => c.url);
    const camIds = (sceneRef.current?.children ?? [])
      .filter((c) => c.userData.isCameraObject === true && c.userData.groupId === groupId && c.userData.characterUrl !== excludeId)
      .map((c) => c.userData.characterUrl as string);
    return [...charIds, ...camIds];
  }
  // SỬA (lỗi thật phát hiện qua video user gửi: "gộp nhân vật rồi gắn vào path thì vật thể bị tách ra" —
  // lần 2, SAU khi đã sửa setPathTarget) — root cause THẬT SỰ nằm ở ĐÂY: thêm 1 nhân vật làm đích PHỤ
  // (addPathSecondaryTarget) không tự di chuyển gì cả, nhưng useEffect seekSceneToTime bên component cha
  // (ThreeDBuilderClient.tsx, dep pathList) LẬP TỨC gọi seekPathMotion cho đích đó để ghim vị trí theo
  // playhead — và updatePathAnimation (chạy mỗi khung hình lúc Play) cũng set thẳng group.position như
  // vậy cho CẢ đích chính lẫn đích phụ. Cả 2 hàm này trước đây chỉ di chuyển ĐÚNG group của riêng
  // characterUrl, bỏ quên hoàn toàn các thành viên khác cùng groupId — khác hẳn setPathTarget (lúc GÁN
  // đích chính lần đầu) đã propagate đúng, nên lỗi CHỈ xuất hiện khi path đã chạy/seek (Play, kéo
  // timeline, hoặc thêm đích phụ — trường hợp trong video). Tách logic "tính delta rồi cộng dồn cho mọi
  // thành viên khác trong nhóm" thành 1 hàm dùng chung, gọi lại ở cả seekPathMotion lẫn updatePathAnimation
  // thay vì chỉ có ở setPathTarget.
  // SỬA (lỗi thật phát hiện NGAY SAU lần sửa trên, qua video user gửi kế tiếp: 1 thành viên trong nhóm bay
  // vọt lên trời/ra xa khỏi lưới, kèm lỗi console "Maximum update depth exceeded") — bản ĐẦU TIÊN của hàm
  // này gọi reportCharacterOrCameraMove (= reportTransform + onCharacterElevate + onCharacterMove) cho
  // thành viên BỊ KÉO THEO. onCharacterMove/onCharacterElevate ở ThreeDBuilderClient.tsx đều setCharacters
  // (tạo mảng `characters` MỚI mỗi lần gọi, bất kể giá trị có đổi hay không) — mà `characters` lại nằm
  // trong dependency array của chính useEffect gọi seekSceneToTime -> seekPathMotion (xem ghi chú ở
  // seekSceneToTime). Kết quả: gọi seekPathMotion -> propagateGroupMove -> onCharacterMove -> setCharacters
  // -> effect chạy lại -> seekPathMotion lại -> ... vòng lặp tự nuôi KHÔNG bị chặn bởi khung hình/setInterval
  // nào cả (chạy nhanh hết mức React cho phép), mỗi vòng cộng dồn thêm delta vào vị trí -> nổ ra xa gần như
  // tức thời. Đây là lý do code GỐC của seekPathMotion (trước khi có path này) chỉ gọi mỗi reportTransform
  // cho CHÍNH đích đang seek, KHÔNG BAO GIỜ gọi onCharacterMove/onCharacterElevate — 2 hàm đó vốn chỉ an
  // toàn gọi từ những nơi KHÔNG nằm trong effect phụ thuộc `characters` (vd dragging-changed, hàm này gọi
  // từ updatePathAnimation thì an toàn vì đó là vòng lặp render, không phải effect). Giờ sửa đúng NHƯ VẬY:
  // fullReport=false (mặc định, dùng trong seekPathMotion) chỉ gọi reportTransform (an toàn, chỉ set state
  // UI cục bộ selectedTransform/selectedCameraTransform, KHÔNG đụng `characters`/`cameraList`) — mất đồng bộ
  // elevationY/x,y chuẩn hoá của thành viên bị kéo theo cho tới lần "Dựng lại mannequin" kế tiếp, chấp nhận
  // được, còn hơn vòng lặp vô hạn. fullReport=true (dùng trong updatePathAnimation, lúc t>=1 — ngoài effect,
  // an toàn) thì báo đầy đủ như applyRingDrag/objectChange đã làm.
  // SỬA (lỗi thật phát hiện qua video user gửi: "gộp xe moto với nhân vật thì nhân vật ngồi đúng hướng,
  // sau khi gắn moto vào path thì nhân vật ngồi trên moto đã đổi hướng") — hàm này TRƯỚC ĐÂY chỉ cộng dồn
  // ĐỘ DỊCH CHUYỂN (position delta) cho thành viên khác cùng nhóm, bỏ qua việc đích CHÍNH (vd xe moto) còn
  // tự XOAY theo tiếp tuyến path (facing="path", xem `group.rotation.y = atan2(...)` ở setPathTarget/
  // seekPathMotion/updatePathAnimation) — nhân vật bị kéo theo chỉ dịch chuyển tới vị trí mới, KHÔNG xoay
  // theo, nên vẫn giữ nguyên góc cũ trong khi xe bên dưới đã xoay sang hướng khác — lệch hẳn khỏi yên xe,
  // trông như nhân vật tự đổi hướng sai. Thêm tham số oldRotY: coi CẢ NHÓM là 1 khối cứng — ngoài dịch
  // chuyển, thành viên khác còn XOAY QUANH vị trí MỚI của đích chính đúng bằng góc rotDelta mà đích chính
  // vừa xoay thêm, dùng công thức orbit-quanh-pivot y hệt applyRingDrag (tay cầm vòng tròn) — rotDelta=0
  // tự rút gọn về đúng phép tịnh tiến thuần như bản cũ, không đổi hành vi mọi trường hợp đã chạy đúng (path
  // thẳng/không xoay).
  function propagateGroupMove(
    id: string,
    group: THREE.Group,
    oldPos: THREE.Vector3,
    fullReport: boolean = false,
    oldRotY: number = group.rotation.y
  ) {
    const newPos = group.position;
    // SỬA (lỗi thật phát hiện qua phản hồi user: "gắn cái [đích chính] vào path thì nó quay đúng chiều,
    // còn vật thể gộp cùng quay TRÁI CHIỀU" — rotDelta ở đây TRƯỚC ĐÂY là hiệu số thô (new - old) của
    // rotation.y, KHÔNG quy về khoảng [-π, π] trước khi dùng, khác với applyRingDrag (tay cầm vòng tròn
    // xoay nhóm thủ công) đã có sẵn bước "while (delta > PI) delta -= 2*PI; ..." — bỏ sót bước này gây lỗi
    // RÕ RỆT nhất ở seekPathMotion/updatePathAnimation (chạy MỖI khung hình): góc atan2 của đích chính nhảy
    // qua lại quanh ranh giới ±180° giữa 2 khung hình liên tiếp (vd từ +179° sang -179°, đổi hướng thật rất
    // nhỏ ~2° nhưng hiệu số thô ra tới ~358°) — thành viên gộp dùng CỘNG DỒN (og.rotation.y += rotDelta,
    // khác đích chính luôn SET TUYỆT ĐỐI lại mỗi khung hình nên tự sửa đúng ngay) nên lỗi ~360° này bị GHI
    // ĐÈ VĨNH VIỄN vào góc xoay, làm thành viên gộp lệch hẳn 1 vòng — nhìn như xoay ngược/sai chiều so với
    // đích chính dù đích chính vẫn hiện đúng. Quy rotDelta về đúng khoảng [-π, π] (luôn chọn hướng xoay
    // NGẮN HƠN) trước khi dùng, y hệt applyRingDrag.
    let rotDelta = group.rotation.y - oldRotY;
    while (rotDelta > Math.PI) rotDelta -= Math.PI * 2;
    while (rotDelta < -Math.PI) rotDelta += Math.PI * 2;
    const hasMove = newPos.distanceToSquared(oldPos) > 1e-12;
    const hasRotate = Math.abs(rotDelta) > 1e-9;
    if (!hasMove && !hasRotate) return;
    const myGroupId = getGroupId(id);
    if (!myGroupId) return;
    const cos = Math.cos(rotDelta);
    const sin = Math.sin(rotDelta);
    for (const otherId of getGroupMemberIds(myGroupId, id)) {
      const og = findCharacterGroupByUrl(otherId) ?? findCameraGroup(otherId);
      if (!og) continue;
      const relX = og.position.x - oldPos.x;
      const relZ = og.position.z - oldPos.z;
      og.position.x = newPos.x + (relX * cos + relZ * sin);
      og.position.y += newPos.y - oldPos.y;
      og.position.z = newPos.z + (-relX * sin + relZ * cos);
      if (hasRotate) og.rotation.y += rotDelta;
      if (attachedGroupRef.current === og) attachTranslateHandle(og);
      if (fullReport) reportCharacterOrCameraMove(otherId, og);
      else reportTransform(og, otherId);
    }
  }
  // "Gộp"/"Tách nhóm" cho camera (panel camera, cùng tinh thần toggleGroupMember/leaveGroup bên nhân vật) —
  // camera không có state cha nên set THẲNG userData.groupId rồi báo lại danh sách camera (reportCamerasList
  // giờ gồm cả groupId) để panel biết hiện đúng badge "Đang gộp với".
  function setCameraGroupId(id: string, groupId: string | null) {
    const group = findCameraGroup(id);
    if (!group) return;
    group.userData.groupId = groupId ?? undefined;
    reportCamerasList();
  }

  // SỬA (phản hồi thật user, panel camera đầy đủ: "Look-at") — xoay vật thể camera để nhắm THẲNG vào 1
  // điểm world cụ thể, dùng CHUNG công thức lookAt+rotateY(PI)+up ổn định đã sửa lỗi gimbal-lock trước đó
  // (xem computeOrbitUpVector) — suy ngược az/pitch từ VECTOR hướng camera->target thật (không orbit quanh
  // tâm nào cả, chỉ cần ĐÚNG hướng), rồi tái dùng y hệt logic đặt up.
  // SỬA (phản hồi thật user: "camera không chĩa ống kính vào nhân vật" — orbit/cut-to mới thêm tự gọi
  // lookAt() trực tiếp, QUÊN bước bù rotateY(Math.PI) mà hàm NÀY đã làm đúng từ trước — nới kiểu tham số
  // từ Group sang Object3D (Group vốn kế thừa Object3D, không đổi hành vi chỗ gọi cũ nào) để dùng lại được
  // CHO CẢ các Object3D tạm (scratch) trong computeOrbitStepPose/computeCutToStepPose, không chỉ group
  // camera thật — tránh viết lặp lại logic lookAt+rotateY này thêm lần nữa, dễ quên bù như đã xảy ra.
  function orientCameraGroupAt(group: THREE.Object3D, target: THREE.Vector3) {
    const dir = new THREE.Vector3().subVectors(target, group.position);
    const horiz = Math.sqrt(dir.x * dir.x + dir.z * dir.z);
    const az = Math.atan2(dir.x, dir.z);
    const pitch = Math.atan2(dir.y, horiz);
    computeOrbitUpVector(az, pitch, 0, group.up);
    group.lookAt(target);
    group.rotateY(Math.PI);
  }
  // SỬA (phản hồi thật user: "khi đã gắn camera vào nhân vật nào thì nhân vật đó dù có di chuyển thì
  // camera cũng xoay theo nhân vật đó") — setCameraLookAtTarget trước đây chỉ nhắm camera vào vị trí
  // nhân vật TẠI THỜI ĐIỂM gán (1 lần), nhân vật đi tiếp (path/Motion/kéo tay) thì camera đứng yên không
  // xoay theo nữa — chạy mỗi khung hình (gọi trong loop() chính, SAU updatePathAnimation để đọc đúng vị
  // trí nhân vật MỚI NHẤT trong đúng khung hình đó): với MỌI camera đang có lookAtTargetUrl, đọc lại vị
  // trí world HIỆN TẠI của đích rồi xoay lại camera theo — y hệt orientCameraGroupAt lúc gán, chỉ khác là
  // lặp lại liên tục thay vì 1 lần. Rẻ (chỉ Three.js, không gọi setState) nên chạy mỗi frame vô tư; chỉ
  // report lên state cha (reportCameraTransform, để panel Rotation/Look-at hiện số LIVE) khi camera NÀY
  // đang được chọn — tránh spam setState cho camera không ai nhìn tới.
  function updateCameraLookAtFollow() {
    const scene = sceneRef.current;
    if (!scene) return;
    for (const obj of scene.children) {
      if (obj.userData.isCameraObject !== true) continue;
      const targetUrl = obj.userData.lookAtTargetUrl as string | undefined;
      if (!targetUrl) continue;
      const group = obj as THREE.Group;
      const targetGroup = findCharacterGroupByUrl(targetUrl) ?? findCameraGroup(targetUrl);
      if (!targetGroup) continue;
      const point = targetGroup.position;
      group.userData.lookAt = point.clone();
      orientCameraGroupAt(group, point);
      if (attachedGroupRef.current === group) {
        attachTranslateHandle(group);
        syncPreviewCamFrom(group);
        reportCameraTransform(group);
      }
    }
  }

  // SỬA (phản hồi thật user, panel camera đầy đủ) — đồng bộ camera xem trước (panel phải) khớp ĐÚNG 1
  // group camera cụ thể — dùng ở MỌI nơi vừa sửa tay qua panel (Transform/Lens/Look-at) để thấy hiệu ứng
  // NGAY, không cần đợi tới lượt camera đó được chọn lại. Tiêu cự (focalLengthMm) quy đổi sang FOV dọc
  // theo quy ước cảm biến full-frame 24mm — công thức chuẩn nhiếp ảnh: FOV = 2*atan(sensor/2f).
  function syncPreviewCamFrom(group: THREE.Group) {
    const previewCam = previewCameraRef.current;
    if (!previewCam) return;
    previewCam.position.copy(group.position);
    previewCam.quaternion.copy(group.quaternion);
    const focal = (group.userData.focalLengthMm as number) ?? DEFAULT_FOCAL_MM;
    const vFovDeg = THREE.MathUtils.radToDeg(2 * Math.atan(CAMERA_SENSOR_HEIGHT_MM / (2 * focal)));
    if (Math.abs(previewCam.fov - vFovDeg) > 0.01) {
      previewCam.fov = vFovDeg;
      previewCam.updateProjectionMatrix();
    }
  }

  // SỬA (phản hồi thật user, video mẫu topview.ai: dialog "Render preview" — chọn camera + Current frame +
  // Resolution + Aspect ratio rồi xuất 1 ảnh tĩnh) — chụp 1 khung hình THẬT từ ĐÚNG góc nhìn của camera
  // `cameraId` tại kích thước widthPx×heightPx, trả về data URL PNG. Cố ý KHÔNG dùng rendererRef/
  // previewCameraRef sẵn có (những cái đó gắn với kích thước khung 3D chính/ô preview nhỏ, đổi kích thước
  // tạm thời rồi trả lại dễ gây giật hình 1 khung hình lúc đang hiển thị) — tạo 1 WebGLRenderer MỚI, dùng
  // xong disposes() + forceContextLoss() NGAY (không giữ lại instance nào) nên không tích luỹ WebGL context
  // (đã từng gây bug "quá nhiều context -> màn hình đen" ở phiên làm việc trước — xem ghi chú ở
  // cameraPreviewBox bên ThreeDBuilderClient.tsx). preserveDrawingBuffer: true để toDataURL() đọc được ảnh
  // vừa render NGAY, không cần đợi 1 vòng repaint của trình duyệt.
  // SỬA (phản hồi thật user: "khi không có camera thì lấy màn hình chính để render" — Render preview giờ
  // cho xuất CẢ từ góc orbit đang xem trong khung 3D chính, không bắt buộc phải đặt 1 vật thể camera nào)
  // — gộp chung logic "lấy vị trí/hướng/FOV của nguồn hình đang chụp" cho CẢ 2 trường hợp (camera đặt sẵn
  // vs camera chính cameraRef) vào 1 hàm DÙNG CHUNG cho renderCameraSnapshot/beginVideoCapture/
  // renderVideoCaptureFrame, tránh viết lặp lại if/else ở cả 3 nơi.
  function getExportCameraPose(cameraId: string): { position: THREE.Vector3; quaternion: THREE.Quaternion; vFovDeg: number } | null {
    if (cameraId === EXPORT_CURRENT_VIEW_ID) {
      const mainCam = cameraRef.current;
      if (!mainCam) return null;
      return { position: mainCam.position.clone(), quaternion: mainCam.quaternion.clone(), vFovDeg: mainCam.fov };
    }
    const group = findCameraGroup(cameraId);
    if (!group) return null;
    const focal = (group.userData.focalLengthMm as number) ?? DEFAULT_FOCAL_MM;
    const vFovDeg = THREE.MathUtils.radToDeg(2 * Math.atan(CAMERA_SENSOR_HEIGHT_MM / (2 * focal)));
    return { position: group.position.clone(), quaternion: group.quaternion.clone(), vFovDeg };
  }
  function renderCameraSnapshot(cameraId: string, widthPx: number, heightPx: number): string | null {
    const scene = sceneRef.current;
    const pose = getExportCameraPose(cameraId);
    if (!scene || !pose) return null;
    const aspect = widthPx / heightPx;
    const cam = new THREE.PerspectiveCamera(pose.vFovDeg, aspect, 0.1, 100);
    cam.position.copy(pose.position);
    cam.quaternion.copy(pose.quaternion);
    cam.updateMatrixWorld(true);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(widthPx, heightPx);
    // SỬA (phản hồi thật user: "trong camera chưa có bóng chỉ có trong 3d" — cùng gốc lỗi với ô "Camera
    // preview": renderer RIÊNG này (dùng để render ảnh Export) cũng phải tự bật shadowMap, không kế thừa
    // được từ renderer chính của khung 3D lớn.
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // Ẩn tạm thân máy mọi camera trong lúc chụp — camera đang chụp không được tự quay vào chính nó (y hệt
    // cách previewRenderRef đã làm cho ô "Camera preview" nhỏ).
    const cameraObjects = scene.children.filter((c) => c.userData.isCameraObject === true);
    const prevVisible = cameraObjects.map((c) => c.visible);
    for (const c of cameraObjects) c.visible = false;
    renderer.render(scene, cam);
    cameraObjects.forEach((c, i) => {
      c.visible = prevVisible[i];
    });
    const dataUrl = renderer.domElement.toDataURL("image/png");
    renderer.dispose();
    renderer.forceContextLoss();
    return dataUrl;
  }

  // SỬA (phản hồi thật user: "có" — làm tiếp phần xuất Video của dialog "Render preview") — renderer/camera
  // RIÊNG cho 1 LƯỢT ghi video (khác renderCameraSnapshot: ảnh tĩnh tạo-dùng-huỷ ngay trong 1 lần gọi, còn
  // video cần GIỮ LẠI renderer qua NHIỀU lần render() liên tiếp — mỗi khung hình 1 lần, trong lúc
  // MediaRecorder ở phía cha đang ghi hình .captureStream() của canvas này) — lưu vào videoCaptureRef, cha
  // gọi renderVideoCaptureFrame() sau mỗi lần seekSceneToTime() một khung hình mới, rồi endVideoCapture()
  // dispose khi xong — đảm bảo KHÔNG tích luỹ WebGL context dù ghi video nhiều lần liên tiếp trong 1 phiên.
  const videoCaptureRef = useRef<{ renderer: THREE.WebGLRenderer; cam: THREE.PerspectiveCamera } | null>(null);
  function beginVideoCapture(cameraId: string, widthPx: number, heightPx: number): HTMLCanvasElement | null {
    const scene = sceneRef.current;
    const pose = getExportCameraPose(cameraId);
    if (!scene || !pose) return null;
    videoCaptureRef.current?.renderer.dispose();
    const aspect = widthPx / heightPx;
    const cam = new THREE.PerspectiveCamera(pose.vFovDeg, aspect, 0.1, 100);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(widthPx, heightPx);
    // SỬA (cùng lý do trên — "trong camera chưa có bóng chỉ có trong 3d") — renderer ghi video cũng cần
    // tự bật shadowMap riêng.
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    videoCaptureRef.current = { renderer, cam };
    return renderer.domElement;
  }
  // Render ĐÚNG 1 khung hình vào renderer đã dựng ở beginVideoCapture — cha gọi hàm này SAU KHI đã
  // seekSceneToTime() xong (dáng/vị trí mọi nhân vật/path đã ghim đúng khung hình đó), lấy ĐÚNG vị trí/
  // hướng camera THẬT tại thời điểm này (camera có thể đang di chuyển theo path/gộp nhóm — đọc lại mỗi
  // khung hình, không chụp 1 lần duy nhất lúc beginVideoCapture).
  function renderVideoCaptureFrame(cameraId: string) {
    const entry = videoCaptureRef.current;
    const scene = sceneRef.current;
    const pose = getExportCameraPose(cameraId);
    if (!entry || !scene || !pose) return;
    entry.cam.position.copy(pose.position);
    entry.cam.quaternion.copy(pose.quaternion);
    entry.cam.updateMatrixWorld(true);
    const cameraObjects = scene.children.filter((c) => c.userData.isCameraObject === true);
    const prevVisible = cameraObjects.map((c) => c.visible);
    for (const c of cameraObjects) c.visible = false;
    entry.renderer.render(scene, entry.cam);
    cameraObjects.forEach((c, i) => {
      c.visible = prevVisible[i];
    });
  }
  function endVideoCapture() {
    videoCaptureRef.current?.renderer.dispose();
    videoCaptureRef.current?.renderer.forceContextLoss();
    videoCaptureRef.current = null;
  }

  // SỬA (phản hồi thật user, panel camera đầy đủ: dropdown chọn camera) — quét lại TOÀN BỘ danh sách
  // camera hiện có trong cảnh, báo ngược lên cha — gọi sau MỌI thao tác đổi số lượng/tên (thêm preset,
  // xoá bằng Delete, đổi tên qua renameCamera).
  function reportCamerasList() {
    if (!onCamerasListChanged) return;
    const scene = sceneRef.current;
    if (!scene) return;
    const list = scene.children
      .filter((c) => c.userData.isCameraObject === true)
      .map((c) => ({
        id: c.userData.characterUrl as string,
        name: (c.userData.cameraName as string) ?? "Camera",
        groupId: (c.userData.groupId as string | undefined) ?? null,
      }));
    onCamerasListChanged(list);
  }

  // SỬA (phản hồi thật user: gửi video tham khảo topview.ai — "Place on object" làm lại THEO ĐÚNG kiểu
  // tham khảo: bấm nút → chờ bấm TRÚNG 1 vật bất kỳ trong khung 3D (xem enterPlaceOnObjectPickMode/
  // handlePointerDown) → vật đang đặt TỰ DỊCH CHUYỂN hẳn sang đúng tâm X/Z của vật đích rồi nâng lên đúng
  // mặt trên — khác hẳn cách cũ (placeOnObjectBelow, đã bỏ hẳn) phải tự kéo chồng lên vật khác trước rồi
  // mới bấm nút tự dò bên dưới, dễ trật vì đòi hỏi chồng lấn X/Z từ trước.
  function placeOnObjectAt(sourceUrl: string, targetUrl: string) {
    const scene = sceneRef.current;
    if (!scene) return;
    const group = scene.children.find(
      (c) => c.userData.isCharacterMannequin === true && c.userData.characterUrl === sourceUrl
    ) as THREE.Group | undefined;
    const targetGroup = scene.children.find(
      (c) => c.userData.isCharacterMannequin === true && c.userData.characterUrl === targetUrl
    ) as THREE.Group | undefined;
    if (!group || !targetGroup) return;
    const targetBox = new THREE.Box3().setFromObject(targetGroup);
    const newX = (targetBox.min.x + targetBox.max.x) / 2;
    const newZ = (targetBox.min.z + targetBox.max.z) / 2;
    const newY = targetBox.max.y;
    group.position.set(newX, newY, newZ);
    const url = attachedCharacterUrlRef.current;
    if (url === sourceUrl) attachTranslateHandle(group); // tay cầm bám theo nếu đang chọn đúng vật này
    onCharacterElevate?.(sourceUrl, newY);
    if (onCharacterMove) {
      const nx = Math.min(1, Math.max(0, newX / 5 + 0.5));
      const depth = Math.min(5, Math.max(0, -newZ));
      const ny = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
      onCharacterMove(sourceUrl, { x: nx, y: ny });
    }
    reportTransform(group, sourceUrl);
  }
  // Bật chế độ chờ — cú bấm TIẾP THEO trong khung 3D (xem handlePointerDown) trúng vật nào thì đặt NGAY
  // vật sourceUrl lên trên vật đó (placeOnObjectAt). Không trúng gì (hoặc trúng camera/chính nó) = huỷ.
  function enterPlaceOnObjectPickMode(sourceUrl: string) {
    placeOnObjectPickPendingUrlRef.current = sourceUrl;
    setPlaceOnObjectPickUrl(sourceUrl);
  }
  function exitPlaceOnObjectPickMode() {
    placeOnObjectPickPendingUrlRef.current = null;
    setPlaceOnObjectPickUrl(null);
  }

  // Tạo 1 vật thể camera MỚI (không tái dùng/đè lên vật cũ — xem buildCameraObjectGroup trong effect dựng
  // scene chính) tại đúng vị trí/hướng theo preset, neo theo nhân vật ĐANG CHỌN (chỉ tính nhân vật THẬT,
  // loại trừ camera khác — xem lọc !isCameraObject bên dưới, tránh 1 camera lỡ đang được chọn lại bị lấy
  // làm tâm cho camera MỚI) làm tâm quỹ đạo, fallback INSPECT_TARGET nếu chưa chọn ai.
  function countCameraObjects(): number {
    return sceneRef.current?.children.filter((c) => c.userData.isCameraObject === true).length ?? 0;
  }
  let cameraObjectSeq = 0;
  function buildCameraObjectGroup(): THREE.Group {
    const group = new THREE.Group();
    const camBodyMat = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.35, metalness: 0.4 });
    const camBody = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.18, 0.2), camBodyMat);
    group.add(camBody);
    const camLens = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.08, 0.13, 16), camBodyMat);
    camLens.rotation.x = Math.PI / 2;
    camLens.position.set(0, 0, -0.17);
    group.add(camLens);
    const apex = new THREE.Vector3(0, 0, -0.12);
    const fw = 0.38, fh = 0.22, fd = 0.85;
    const corners = [
      new THREE.Vector3(-fw, -fh, -fd),
      new THREE.Vector3(fw, -fh, -fd),
      new THREE.Vector3(fw, fh, -fd),
      new THREE.Vector3(-fw, fh, -fd),
    ];
    const wirePts: THREE.Vector3[] = [];
    for (const c of corners) wirePts.push(apex, c);
    wirePts.push(corners[0], corners[1], corners[1], corners[2], corners[2], corners[3], corners[3], corners[0]);
    const wireGeo = new THREE.BufferGeometry().setFromPoints(wirePts);
    const wire = new THREE.LineSegments(wireGeo, new THREE.LineBasicMaterial({ color: 0x93c5fd }));
    group.add(wire);
    // SỬA (phản hồi thật user: "cho mô hình camera nhỏ xuống", rồi "nhỏ thêm 1 chút") — co nhỏ ĐỀU cả
    // model (thân máy + ống kính + khung dây trường nhìn) bằng 1 scale chung, đơn giản hơn hẳn việc sửa
    // lại từng kích thước hình học riêng lẻ ở trên — vẫn giữ đúng tỉ lệ hình dạng cũ, chỉ nhỏ lại.
    group.scale.setScalar(0.35);
    return group;
  }
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Cameras" + sau đó phản hồi SỬA LẠI quan trọng: "khi mới
  // mở ra chọn camera... không được tự xoay khung 3D theo, vật thể vẫn giữ nguyên chỉ có camera xuất hiện
  // đúng vị trí" — TRƯỚC ĐÂY hàm này vừa đặt vật thể camera VỪA re-aim luôn camera xem trước CHÍNH (orbit
  // viewport, qua inspectAzimuthRef/inspectPitchRef/inspectDistanceRef/inspectRollRef) theo preset, khiến
  // khung làm việc tự nhảy góc mỗi lần chọn preset — SAI theo đúng yêu cầu mới: khung làm việc PHẢI đứng
  // yên, chỉ vật thể camera xuất hiện/di chuyển. Đã BỎ HẲN 4 dòng gán vào inspect*Ref — xem enterCameraView
  // bên dưới cho cách ĐÚNG để chuyển khung chính sang nhìn qua 1 camera cụ thể (chủ động bấm "Enter camera
  // view", không tự động theo preset nữa). Kẹp biên GIỐNG HỆT giới hạn thật khi kéo chuột/lăn chuột thủ
  // công (handlePointerMove/handleWheel — pitch 10°-85°, khoảng cách 3-20) vẫn giữ nguyên, chỉ áp dụng cho
  // CHÍNH vật thể camera mới tạo (không còn liên quan gì tới orbit viewport nữa).
  // SỬA (lỗi thật phát hiện qua ảnh user chụp: "Side close camera phải thẳng hàng với nhân vật" — camera
  // nổi CAO HẲN lên so với điểm nhắm, không cùng 1 đường ngang) — nguyên nhân: sàn pitch tối thiểu cũ
  // (10°) buộc MỌI preset, kể cả các góc máy "ngang tầm mắt" bình thường (Front/Side/Back/Over the
  // shoulder), luôn bị đẩy cao hơn điểm nhắm ít nhất 10° dù preset chủ đích đặt pitch=0 (thẳng hàng). Hạ
  // sàn xuống ÂM (-80°) để pitch=0 THẬT SỰ giữ camera cùng độ cao với điểm nhắm (thẳng hàng đúng nghĩa),
  // đồng thời cho phép pitch ÂM thật — "Low angle" giờ có thể đặt camera THẤP HƠN điểm nhắm (nhìn ngước
  // lên), đúng bản chất "góc thấp" thay vì chỉ xấp xỉ gần ngang như trước (MIN cũ 10° không bao giờ cho
  // camera xuống dưới điểm nhắm).
  function setCameraView(azimuthRad: number, pitchRad: number, distance: number, label?: string, rollRad = 0) {
    const MIN_PITCH = (-80 * Math.PI) / 180;
    const MAX_PITCH = (85 * Math.PI) / 180;
    const clampedPitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, pitchRad));
    // SỬA (phản hồi thật user: "rút ngắn khoảng cách... thêm nữa" x3 — nhiều preset lần lượt chạm trần
    // tối thiểu cũ 3 rồi 2 rồi 1.2, không hạ thêm được nữa mỗi lần) — hạ sàn tối thiểu 1.2 -> 0.8 để các
    // preset gần (close-up, low angle, over the shoulder...) áp sát nhân vật hơn nữa.
    const clampedDist = Math.min(20, Math.max(0.8, distance));

    // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview": "camera hiện ra tại khu vực làm việc
    // lấy vị trí nhân vật mặc định làm chuẩn, hiển thị TẤT CẢ các camera đã chọn") — mỗi lần gọi THÊM 1
    // vật thể camera MỚI vào cảnh (không còn đè lên vật cũ), gắn isCharacterMannequin=true để dùng chung
    // hệ thống bấm-chọn/kéo gizmo có sẵn của nhân vật (xem pickMannequinAt/selectCharacter), cộng
    // isCameraObject=true để phân biệt (bỏ qua khi dọn dẹp rebuild nhân vật, không có khối scale — xem 2
    // chỗ đã sửa phía trên).
    const scene = sceneRef.current;
    if (scene) {
      const anchor = new THREE.Vector3(INSPECT_TARGET_DEFAULT.x, INSPECT_TARGET_DEFAULT.y, INSPECT_TARGET_DEFAULT.z);
      // SỬA (lỗi thật phát hiện qua ảnh user chụp: "Side close camera phải thẳng trục với nhân vật" — camera
      // đặt THẤP HƠN hẳn, ảnh xem trước lại chỉ thấy 2 chân y hệt lỗi cũ) — nguyên nhân: lần test đó KHÔNG
      // có nhân vật nào đang được CHỌN (attachedCharacterUrlRef null) lúc bấm preset, nên anchor rơi về
      // fallback INSPECT_TARGET cố định, bỏ qua hẳn phần offset lên ngang ngực đã sửa trước đó — chỉ áp
      // dụng khi CÓ chọn, không phải mặc định. Đổi sang: ưu tiên nhân vật ĐANG CHỌN, nếu chưa chọn ai thì
      // tự lấy NHÂN VẬT BẤT KỲ đang có trong cảnh làm chuẩn (không bắt buộc phải bấm chọn trước mới đúng) —
      // chỉ còn rơi về INSPECT_TARGET khi cảnh THẬT SỰ trống, chưa có nhân vật nào cả.
      const selUrl = attachedCharacterUrlRef.current;
      let anchorGroup = selUrl
        ? (scene.children.find(
            (c) => c.userData.isCharacterMannequin === true && c.userData.characterUrl === selUrl && !c.userData.isCameraObject
          ) as THREE.Group | undefined)
        : undefined;
      if (!anchorGroup) {
        anchorGroup = scene.children.find(
          (c) => c.userData.isCharacterMannequin === true && !!c.userData.characterUrl && !c.userData.isCameraObject
        ) as THREE.Group | undefined;
      }
      if (anchorGroup) {
        anchor.copy(anchorGroup.position);
        // SỬA (lỗi thật phát hiện qua ảnh user chụp: "vị trí camera mặc định không đúng" — ảnh xem trước
        // chỉ thấy 2 CHÂN nhân vật) — group.position là gốc NHÂN VẬT (ngay CHÂN, y≈0), không phải điểm
        // nhắm hợp lý cho máy quay. Lúc khoảng cách còn xa (trước khi rút ngắn nhiều lần theo yêu cầu),
        // trường nhìn đủ rộng để vẫn lấy được cả người dù nhắm vào chân — nhưng giờ khoảng cách đã rất
        // gần (có preset chỉ còn 1 world unit), nhắm vào chân khiến khung hình chỉ còn thấy từ đầu gối
        // trở xuống. Nhắm lên cao hơn, khoảng NGANG NGỰC (~55% chiều cao nhân vật — effectiveHeight đã
        // tính đúng theo TỪNG model, xem templateMeta ở effect "Dựng lại mannequin"), giống quy ước quay
        // phim thật (máy quay luôn canh theo tầm mắt/ngực chủ thể, không phải canh theo chân). Dùng
        // thẳng characterHeightUnits (chiều cao chuẩn mọi nhân vật THẬT được co giãn về đúng mức này —
        // xem TARGET_HEIGHT ở effect "Dựng lại mannequin"), không cần đo lại riêng từng group.
        anchor.y += characterHeightUnits * 0.55;
      }
      const pos = new THREE.Vector3(
        anchor.x + Math.sin(azimuthRad) * Math.cos(clampedPitch) * clampedDist,
        anchor.y + Math.sin(clampedPitch) * clampedDist,
        anchor.z + Math.cos(azimuthRad) * Math.cos(clampedPitch) * clampedDist
      );
      const gizmo = buildCameraObjectGroup();
      gizmo.position.copy(pos);
      // SỬA (lỗi thật phát hiện qua ảnh user chụp: "ống kính phải quay vào nhân vật" — ống kính/khung dây
      // quay NGƯỢC, chĩa RA XA nhân vật) — Object3D.lookAt() của three.js có 2 nhánh hoàn toàn khác nhau:
      // với Camera/Light thì trục -Z cục bộ quay VỀ target (đúng quy ước máy quay quen thuộc), nhưng với
      // Group/Mesh thường (nhánh else trong source three.js) lại gọi lookAt với eye/target ĐẢO NGƯỢC, kết
      // quả trục +Z cục bộ (không phải -Z) mới là hướng quay về target — nhóm camBody/camLens/wire ở trên
      // dựng dọc trục -Z (coi -Z là "phía trước ống kính", quy ước trực giác hơn) nên bị lệch NGƯỢC hẳn
      // 180° so với target sau khi gọi lookAt trên 1 Group. Xoay bù thêm 180° quanh Y ngay sau lookAt để
      // -Z cục bộ (nơi đặt ống kính) thật sự hướng về anchor, khớp đúng yêu cầu.
      // SỬA (lỗi thật phát hiện qua ảnh user chụp: "top view sai hướng" — xem computeOrbitUpVector/
      // updateCamera, lý do gimbal lock giống hệt camera orbit chính) — đặt up ỔN ĐỊNH trước khi gọi
      // lookAt, roll=0 ở đây vì roll áp riêng qua rotateZ ngay bên dưới, không trộn 2 bước làm 1.
      computeOrbitUpVector(azimuthRad, clampedPitch, 0, gizmo.up);
      gizmo.lookAt(anchor);
      gizmo.rotateY(Math.PI);
      // SỬA (phản hồi thật user, thêm preset "Dutch angle") — xoay quanh ĐÚNG trục Z cục bộ (trục quang
      // học/trục ngắm, vì -Z cục bộ đã là "phía trước ống kính" sau 2 bước lookAt+rotateY ở trên) — roll=0
      // (mọi preset khác) thì không đổi gì so với trước.
      if (rollRad !== 0) gizmo.rotateZ(rollRad);
      const id = `cam-${Date.now()}-${cameraObjectSeq++}`;
      gizmo.userData.isCharacterMannequin = true;
      gizmo.userData.isCameraObject = true;
      gizmo.userData.characterUrl = id;
      gizmo.userData.cameraName = label ?? "Camera";
      gizmo.userData.hipOffsetY = 0; // tâm xoay/tay cầm dịch chuyển ngay tại gốc group, không lệch theo "hông" như nhân vật
      gizmo.userData.handleOffsetY = 0;
      gizmo.userData.focalLengthMm = DEFAULT_FOCAL_MM;
      gizmo.userData.aspect = 16 / 9;
      // Look-at: KHÔNG đặt mặc định (undefined = xoay tự do bằng gizmo/Rotation như trước) — chỉ có khi
      // khách chủ động đặt qua panel (setCameraLookAt), xem CameraTransformInfo.hasLookAt.
      scene.add(gizmo);
      onCamerasChanged?.(countCameraObjects());
      reportCamerasList();

      // SỬA (phản hồi thật user: "khỏi thu nhỏ màn hình khi chọn camera" — bỏ hẳn bước tự zoom orbit ra xa
      // từng thêm để "cứu" các preset đặt quá cao (Bird's-eye/Top wide) — user xác nhận không muốn khung
      // làm việc tự đổi khoảng cách nữa trong MỌI trường hợp, kể cả khi camera tạm thời ngoài khung hình;
      // thà camera khuất tạm (khách tự kéo/zoom xem khi cần) còn hơn màn hình tự "giật" thu nhỏ bất ngờ.
      syncPreviewCamFrom(gizmo);

      // SỬA (phản hồi thật user, gửi ảnh mẫu nút "Enter camera view": "khi camera xuất hiện là nút đã
      // xuất hiện, không cần nhấp chuột vào camera") — TỰ CHỌN LUÔN camera vừa đặt (gắn gizmo + hiện panel
      // Transform/Lens/nút "Enter camera view"), không bắt khách phải bấm trúng nó trong khung 3D nữa —
      // dùng chung selectCharacter (cùng hàm bấm trực tiếp trong khung 3D gọi).
      // SỬA LẦN 2 (phản hồi thật user, gửi video mẫu đúng quy trình: "em hiểu sai ý anh rồi" — ĐÃ BỎ cuộc
      // gọi enterCameraView(gizmo) từng thêm ở đây) — video mẫu cho thấy đặt camera xong, khung làm việc
      // CHÍNH vẫn đứng yên ở góc chỉnh sửa bình thường (KHÔNG tự nhảy sang nhìn xuyên camera), chỉ có NÚT
      // "Enter camera view" + panel Transform/Lens xuất hiện SẴN SÀNG để bấm khi cần — "hiển thị ngay" ở
      // đây nghĩa là HIỆN NÚT/PANEL ngay, không phải TỰ KÍCH HOẠT chế độ xem qua camera ngay. selectCharacter
      // ở trên đã đủ để thoả đúng yêu cầu này, không cần thêm gì nữa.
      selectCharacter(gizmo);
    }
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu tab "Camera moves": Static shot/Tilt up/Tilt down/Pan left/Pan
  // right/Crane up/Crane down/Dolly in) — xác nhận qua AskUserQuestion: muốn camera THẬT SỰ di chuyển/xoay
  // sống động trong khung 3D (không phải chỉ gắn nhãn chuyển động tĩnh) — hoạt ảnh bằng tween thủ công
  // (không dùng thư viện animation ngoài, 1 requestAnimationFrame loop riêng, KHÔNG đụng tới loop chính).
  // Chạy trên vật thể camera ĐANG CHỌN (nếu đang chọn đúng 1 camera); nếu chưa chọn camera nào, tự lấy
  // camera MỚI ĐẶT GẦN NHẤT (cuối mảng scene.children, vì scene.add luôn thêm vào cuối) làm fallback hợp
  // lý — người dùng vừa đặt 1 camera thường muốn áp chuyển động cho ĐÚNG camera đó ngay, không cần bấm
  // chọn lại. Mọi phép xoay dùng rotateX/rotateY CỤC BỘ (quay quanh trục X/Y hiện tại của camera, không
  // phải trục world cố định) — đúng ngữ nghĩa tilt/pan thật (máy quay xoay tại chỗ, không đổi vị trí).
  const TILT_ANGLE = (22 * Math.PI) / 180;
  const PAN_ANGLE = (32 * Math.PI) / 180;
  const CRANE_DIST = 1.1;
  const DOLLY_DIST = 1.4;
  const CAMERA_MOVE_DURATION_MS = 2400;
  function easeInOutCubic(t: number): number {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }
  // SỬA (phản hồi thật user: "camera từ từ tiến vào quanh cô gái quay 1 vòng sau đó chuyển sang người đàn
  // ông" — cần chạy NHIỀU bước LIÊN TIẾP, chờ xong bước này mới chạy bước sau) — đổi hàm này thành trả về
  // Promise, resolve đúng lúc hoạt ảnh chạy xong, để playCameraSequence bên dưới await tuần tự được. Các
  // nơi gọi cũ (nút bấm tay ở tab "Camera moves") không cần sửa gì — không await Promise vẫn chạy bình
  // thường như trước.
  function playCameraMove(moveType: string, durationMs = CAMERA_MOVE_DURATION_MS): Promise<void> {
    const scene = sceneRef.current;
    if (!scene) return Promise.resolve();
    let group = attachedGroupRef.current;
    if (!group || group.userData.isCameraObject !== true) {
      const cams = scene.children.filter((c) => c.userData.isCameraObject === true);
      group = cams.length > 0 ? (cams[cams.length - 1] as THREE.Group) : null;
    }
    if (!group) return Promise.resolve();
    const activeGroup = group;
    const startPos = activeGroup.position.clone();
    const startQuat = activeGroup.quaternion.clone();
    const forwardTmp = new THREE.Vector3();
    const startTime = performance.now();
    return new Promise<void>((resolve) => {
      function tick(now: number) {
        const raw = Math.min(1, (now - startTime) / durationMs);
        const t = easeInOutCubic(raw);
        activeGroup.position.copy(startPos);
        activeGroup.quaternion.copy(startQuat);
        switch (moveType) {
          case "tilt-up":
            activeGroup.rotateX(t * TILT_ANGLE);
            break;
          case "tilt-down":
            activeGroup.rotateX(-t * TILT_ANGLE);
            break;
          case "pan-left":
            activeGroup.rotateY(t * PAN_ANGLE);
            break;
          case "pan-right":
            activeGroup.rotateY(-t * PAN_ANGLE);
            break;
          case "crane-up":
            activeGroup.position.y = startPos.y + t * CRANE_DIST;
            break;
          case "crane-down":
            activeGroup.position.y = Math.max(0.05, startPos.y - t * CRANE_DIST);
            break;
          case "dolly-in":
            forwardTmp.set(0, 0, -1).applyQuaternion(startQuat);
            activeGroup.position.addScaledVector(forwardTmp, t * DOLLY_DIST);
            break;
          case "static":
          default:
            break; // đứng yên — xác nhận đã áp dụng, không đổi gì
        }
        // Đồng bộ ảnh xem trước (panel phải) theo ĐÚNG camera đang chạy hoạt ảnh — chủ động đồng bộ Ở ĐÂY
        // thay vì trông chờ loop() chính (loop() chính chỉ đồng bộ khi camera này CŨNG đang là vật ĐƯỢC CHỌN
        // — camera lấy theo fallback "mới đặt gần nhất" ở trên có thể KHÔNG phải vật đang chọn).
        syncPreviewCamFrom(activeGroup);
        if (attachedGroupRef.current === activeGroup) {
          // Tay cầm dịch chuyển/xoay bám theo vị trí mới mỗi khung hình, + báo panel Transform số LIVE.
          attachTranslateHandle(activeGroup);
          reportCameraTransform(activeGroup);
        }
        if (raw < 1) requestAnimationFrame(tick);
        else resolve();
      }
      requestAnimationFrame(tick);
    });
  }

  // THÊM (phản hồi thật user: "quay quanh cô gái 1 vòng" — chưa hề có kiểu chuyển động nào xoay quanh 1
  // ĐIỂM BÊN NGOÀI camera, 8 kiểu cũ (tilt/pan/crane/dolly) chỉ xoay/dịch TẠI CHỖ hoặc THEO HƯỚNG hiện có,
  // không orbit quanh toạ độ nhân vật khác) — giữ NGUYÊN bán kính + độ cao hiện tại của camera so với tâm
  // nhân vật mục tiêu (không giật về 1 vị trí mặc định nào), chỉ xoay đều quanh trục Y đi qua tâm đó đúng
  // 1 vòng (360°), camera luôn hướng nhìn vào đúng tâm nhân vật suốt quá trình — đúng ngữ nghĩa 1 cú orbit
  // thật trong quay phim. Lưu lại targetUrl vào cameraSequenceLastTargetRef để bước "cut-to" kế tiếp (nếu
  // có) biết tái dùng ĐÚNG offset góc máy này khi chuyển sang nhân vật khác.
  // SỬA (phản hồi thật user: "camera di chuyển xuyên qua bàn" — thử hướng "làm vô hình vật đó" (xem lịch
  // sử sửa cũ: updatePropFadeNearCamera) nhưng vẫn ra kết quả sai/thiếu nhất quán qua nhiều vòng test —
  // "chuyển sang cách tránh vị trí vật thể xung quanh" — BỎ HẲN hướng làm mờ, quay lại hướng NÉ ĐƯỜNG ĐI,
  // nhưng đúng như đã thống nhất: né THEO TỪNG GÓC trên vòng tròn (không đẩy đều cả vòng), để lùi xa 1 vật
  // cản ở góc này không vô tình đẩy camera vào đụng vật khác ở góc khác (đúng lo ngại khách nêu) — xem
  // buildOrbitRadiusProfile/sampleOrbitRadiusProfile.
  const OBSTACLE_MARGIN = 0.4; // mét, khoảng đệm an toàn quanh mỗi vật cản (ngoài bán kính ước lượng của nó)
  const CHARACTER_OBSTACLE_RADIUS = 0.35; // mét, bán kính ước lượng bề ngang 1 người đứng/ngồi (dùng chung cho nhân vật khác, không phải mục tiêu đang quay)
  function getOrbitObstacles(excludeUrl: string): { x: number; z: number; radius: number }[] {
    const scene = sceneRef.current;
    if (!scene) return [];
    const obstacles: { x: number; z: number; radius: number }[] = [];
    for (const obj of scene.children) {
      if (!obj.userData.isCharacterMannequin || obj.userData.isCameraObject === true) continue;
      if (obj.userData.characterUrl === excludeUrl) continue; // chính nhân vật đang orbit quanh — không né chính nó
      const group = obj as THREE.Group;
      if (group.userData.rawScale === true) {
        // Props (bàn/ghế...) — đo đúng kích thước thật qua bounding box, lấy bán kính ngang (mặt phẳng XZ).
        const box = new THREE.Box3().setFromObject(group);
        if (box.isEmpty()) continue;
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        obstacles.push({ x: center.x, z: center.z, radius: Math.max(size.x, size.z) / 2 });
      } else {
        // Nhân vật KHÁC (không phải mục tiêu đang quay) — dùng bán kính ước lượng cố định, đủ dùng (không
        // cần đo chính xác hình học từng người, chỉ cần đừng để camera xuyên qua người ta).
        obstacles.push({ x: group.position.x, z: group.position.z, radius: CHARACTER_OBSTACLE_RADIUS });
      }
    }
    return obstacles;
  }
  const ORBIT_RADIUS_SAMPLES = 36; // mỗi 10°
  function buildOrbitRadiusProfile(targetCenter: THREE.Vector3, baseRadius: number, obstacles: { x: number; z: number; radius: number }[]): number[] {
    const profile = new Array<number>(ORBIT_RADIUS_SAMPLES).fill(baseRadius);
    for (let i = 0; i < ORBIT_RADIUS_SAMPLES; i++) {
      const angle = (i / ORBIT_RADIUS_SAMPLES) * Math.PI * 2;
      let r = baseRadius;
      for (const obs of obstacles) {
        const dx = obs.x - targetCenter.x;
        const dz = obs.z - targetCenter.z;
        const dist = Math.hypot(dx, dz);
        const obsRadius = obs.radius + OBSTACLE_MARGIN;
        if (dist <= obsRadius) continue; // tâm orbit nằm trong/sát vật cản — trường hợp suy biến, bỏ qua
        const obsAngle = Math.atan2(dz, dx);
        let angleDiff = angle - obsAngle;
        angleDiff = Math.atan2(Math.sin(angleDiff), Math.cos(angleDiff)); // chuẩn hoá về [-π, π]
        const halfAngle = Math.asin(Math.min(1, obsRadius / dist));
        // Góc này THẬT SỰ cắt qua vùng cấm của vật cản (nhìn từ tâm orbit) — đẩy bán kính QUA KHỎI vật cản
        // hẳn (dist + obsRadius), không chỉ né vừa đủ chạm biên, để có khoảng đệm an toàn thật.
        if (Math.abs(angleDiff) <= halfAngle) r = Math.max(r, dist + obsRadius);
      }
      profile[i] = r;
    }
    // Làm mượt (trung bình 3 điểm liền kề, có vòng lặp quanh 360°) để bán kính đổi dần, không giật cục giữa
    // 2 mẫu liền nhau.
    return profile.map((_, i) => {
      const prev = profile[(i - 1 + ORBIT_RADIUS_SAMPLES) % ORBIT_RADIUS_SAMPLES];
      const next = profile[(i + 1) % ORBIT_RADIUS_SAMPLES];
      return (prev + profile[i] + next) / 3;
    });
  }
  function sampleOrbitRadiusProfile(profile: number[], angle: number): number {
    const n = profile.length;
    const normalized = (((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
    const idxF = normalized * n;
    const i0 = Math.floor(idxF) % n;
    const i1 = (i0 + 1) % n;
    const frac = idxF - Math.floor(idxF);
    return profile[i0] * (1 - frac) + profile[i1] * frac;
  }
  const cameraSequenceLastTargetRef = useRef<string | null>(null);
  // SỬA (phản hồi thật user: "quay cô gái từ ngực trở lên thì AI trả về cái gì để code tạo đường đi" —
  // xác nhận "ok vậy em làm đi") — bỏ hẳn hằng số TUYỆT ĐỐI cố định (ORBIT_EYE_HEIGHT=1.2, không co giãn
  // theo từng nhân vật) — tính theo TỈ LỆ % chiều cao THẬT của chính nhân vật đó (characterHeightUnits, đã
  // có sẵn + CHÍNH XÁC cho mọi nhân vật dù cao/thấp/trẻ em, cùng công thức 0.55 đã dùng cho camera tĩnh ở
  // setCameraView) — "full" (toàn thân, mặc định) nhắm ngang bụng/ngực ~55% chiều cao; "upper" (cận mặt)
  // nhắm cao hơn ~88% (gần cổ/mặt) VÀ đứng gần hơn hẳn (radiusScale 0.5) + hạ camera xuống ngang đúng điểm
  // nhắm đó (thay vì giữ nguyên độ cao camera cũ, cho khung hình cận mặt tự nhiên, không nhìn chéo từ xa).
  function resolveOrbitFraming(framing: "full" | "upper"): { heightFrac: number; radiusScale: number } {
    return framing === "upper" ? { heightFrac: 0.88, radiusScale: 0.5 } : { heightFrac: 0.55, radiusScale: 1 };
  }
  function playCameraOrbit(targetUrl: string, durationMs = 5000, framing: "full" | "upper" = "full"): Promise<void> {
    const scene = sceneRef.current;
    if (!scene) return Promise.resolve();
    let group = attachedGroupRef.current;
    if (!group || group.userData.isCameraObject !== true) {
      const cams = scene.children.filter((c) => c.userData.isCameraObject === true);
      group = cams.length > 0 ? (cams[cams.length - 1] as THREE.Group) : null;
    }
    const targetGroup = findCharacterGroupByUrl(targetUrl);
    if (!group || !targetGroup) return Promise.resolve();
    const activeGroup = group;
    const { heightFrac, radiusScale } = resolveOrbitFraming(framing);
    const targetCenter = targetGroup.position.clone();
    targetCenter.y += characterHeightUnits * heightFrac;
    const dx = activeGroup.position.x - targetCenter.x;
    const dz = activeGroup.position.z - targetCenter.z;
    const baseRadius = Math.max(0.3, Math.hypot(dx, dz) * radiusScale);
    const startAngle = Math.atan2(dz, dx);
    const camHeight = framing === "upper" ? targetCenter.y : activeGroup.position.y;
    // Né vật cản (bàn/ghế/nhân vật khác) theo TỪNG GÓC trên vòng tròn — xem buildOrbitRadiusProfile. Tính 1
    // LẦN trước khi hoạt ảnh chạy (vật cản không tự di chuyển giữa chừng 1 cú orbit), không phải mỗi khung
    // hình, đỡ tốn tính toán lặp lại vô ích.
    const radiusProfile = buildOrbitRadiusProfile(targetCenter, baseRadius, getOrbitObstacles(targetUrl));
    const startTime = performance.now();
    return new Promise<void>((resolve) => {
      function tick(now: number) {
        const raw = Math.min(1, (now - startTime) / durationMs);
        const angle = startAngle + raw * Math.PI * 2;
        const radius = sampleOrbitRadiusProfile(radiusProfile, angle);
        activeGroup.position.set(targetCenter.x + radius * Math.cos(angle), camHeight, targetCenter.z + radius * Math.sin(angle));
        orientCameraGroupAt(activeGroup, targetCenter);
        syncPreviewCamFrom(activeGroup);
        if (attachedGroupRef.current === activeGroup) {
          attachTranslateHandle(activeGroup);
          reportCameraTransform(activeGroup);
        }
        if (raw < 1) requestAnimationFrame(tick);
        else {
          cameraSequenceLastTargetRef.current = targetUrl;
          resolve();
        }
      }
      requestAnimationFrame(tick);
    });
  }

  // THÊM (phản hồi thật user: "...sau đó chuyển sang người đàn ông" — cắt cảnh SANG nhân vật khác, đúng
  // ngữ nghĩa "cut" dựng phim: đổi ngay lập tức, không chạy hoạt ảnh di chuyển từ từ) — giữ NGUYÊN kiểu
  // khung hình (cùng vector lệch tâm, cùng khoảng cách/độ cao) đang có so với nhân vật VỪA orbit/cut trước
  // đó (cameraSequenceLastTargetRef), chỉ đổi TÂM sang nhân vật mới — giữ phong cách quay nhất quán giữa 2
  // cú máy liền nhau thay vì nhảy về 1 khung hình mặc định vô nghĩa. Chưa có tham chiếu nào trước đó (bước
  // đầu tiên trong chuỗi) thì giữ nguyên vị trí hiện tại, chỉ xoay camera nhìn thẳng vào nhân vật mới.
  // SỬA (phản hồi thật user, prompt điện ảnh thật: "Giai đoạn 3: chuyển camera sang người đàn ông (11-14
  // giây)... Sử dụng Tracking ngang kết hợp Pan mượt mà... Không cắt cảnh đột ngột" — "cut-to" ban đầu
  // thiết kế là CẮT TỨC THÌ (đúng nghĩa "cut" trong dựng phim), nhưng khách cụ thể này lại muốn 1 chuyển
  // tiếp MƯỢT có thời lượng riêng (3 giây), không phải cắt khô khốc) — đổi thành CÓ ANIMATION khi được cho
  // `durationMs` > 0 (nội suy tuyến tính vị trí + slerp góc quay từ tư thế HIỆN TẠI sang tư thế đích tính
  // sẵn), mặc định 300ms (gần như tức thời, giữ đúng hành vi "cut" cũ cho trường hợp không khai báo rõ
  // thời lượng).
  function playCameraCutTo(targetUrl: string, durationMs = 300): Promise<void> {
    const scene = sceneRef.current;
    if (!scene) return Promise.resolve();
    let group = attachedGroupRef.current;
    if (!group || group.userData.isCameraObject !== true) {
      const cams = scene.children.filter((c) => c.userData.isCameraObject === true);
      group = cams.length > 0 ? (cams[cams.length - 1] as THREE.Group) : null;
    }
    const targetGroup = findCharacterGroupByUrl(targetUrl);
    if (!group || !targetGroup) return Promise.resolve();
    const activeGroup = group;
    // "cut-to" chưa có khái niệm framing riêng (chỉ "orbit" mới phân biệt full/upper theo yêu cầu) — dùng
    // mặc định tỉ lệ "full" (0.55) nhất quán với playCameraOrbit khi không chỉ định gì khác.
    const newCenter = targetGroup.position.clone();
    newCenter.y += characterHeightUnits * 0.55;
    const prevTargetUrl = cameraSequenceLastTargetRef.current;
    const prevTargetGroup = prevTargetUrl ? findCharacterGroupByUrl(prevTargetUrl) : null;
    const startPos = activeGroup.position.clone();
    const startQuat = activeGroup.quaternion.clone();
    let endPos = startPos.clone();
    if (prevTargetGroup) {
      const prevCenter = prevTargetGroup.position.clone();
      prevCenter.y += characterHeightUnits * 0.55;
      const offset = startPos.clone().sub(prevCenter);
      endPos = newCenter.clone().add(offset);
    }
    const endScratch = new THREE.Object3D();
    endScratch.position.copy(endPos);
    orientCameraGroupAt(endScratch, newCenter);
    const endQuat = endScratch.quaternion.clone();
    const startTime = performance.now();
    return new Promise<void>((resolve) => {
      function tick(now: number) {
        const raw = Math.min(1, (now - startTime) / durationMs);
        const t = easeInOutCubic(raw);
        activeGroup.position.lerpVectors(startPos, endPos, t);
        activeGroup.quaternion.slerpQuaternions(startQuat, endQuat, t);
        syncPreviewCamFrom(activeGroup);
        if (attachedGroupRef.current === activeGroup) {
          attachTranslateHandle(activeGroup);
          reportCameraTransform(activeGroup);
        }
        if (raw < 1) requestAnimationFrame(tick);
        else {
          cameraSequenceLastTargetRef.current = targetUrl;
          resolve();
        }
      }
      requestAnimationFrame(tick);
    });
  }

  // THÊM (phản hồi thật user: chạy đúng kịch bản nhiều bước "tiến vào -> quay quanh người A -> chuyển
  // sang người B" LIÊN TỤC, không chỉ 1 động tác đơn lẻ) — chạy TUẦN TỰ từng bước (await xong bước này mới
  // sang bước kế), không chạy song song (orbit/dolly chồng lên nhau sẽ ra kết quả vô nghĩa vì cùng ghi đè
  // 1 camera). targetUrl thiếu/không tìm thấy cho bước "orbit"/"cut-to" thì bỏ qua đúng bước đó, không
  // chặn các bước còn lại trong chuỗi.
  type CameraSequenceStep = { type: string; targetUrl?: string; durationSeconds?: number; framing?: "full" | "upper" };
  type CameraSequenceRecord = { cameraId: string; startPos: { x: number; y: number; z: number }; startQuat: { x: number; y: number; z: number; w: number } };
  async function playCameraSequence(steps: CameraSequenceStep[]): Promise<CameraSequenceRecord | null> {
    cameraSequenceLastTargetRef.current = null;
    // THÊM (phản hồi thật user: "làm thật chức năng Timeline, kéo playhead qua dải camera phải thấy camera
    // di chuyển đúng quỹ đạo" — cần GHI LẠI điểm xuất phát THẬT (trước khi chạy bước đầu tiên) + camera nào
    // đã chạy, để ThreeDBuilderClient.tsx lưu thành 1 "dải" trên track Transform, và setCameraSequenceAtTime
    // bên dưới tái tạo lại ĐÚNG quỹ đạo này một cách thuần tuý (không animation) tại bất kỳ mốc giây nào khi
    // scrub — PHẢI replay từ ĐÚNG 1 điểm xuất phát cố định, không phải "camera đang đứng đâu lúc đó".
    const scene = sceneRef.current;
    let group = attachedGroupRef.current;
    if (!group || group.userData.isCameraObject !== true) {
      const cams = scene?.children.filter((c) => c.userData.isCameraObject === true) ?? [];
      group = cams.length > 0 ? (cams[cams.length - 1] as THREE.Group) : null;
    }
    if (!group) return null;
    const cameraId = group.userData.characterUrl as string;
    const startPos = { x: group.position.x, y: group.position.y, z: group.position.z };
    const startQuat = { x: group.quaternion.x, y: group.quaternion.y, z: group.quaternion.z, w: group.quaternion.w };
    for (const step of steps) {
      const durationMs = step.durationSeconds !== undefined ? step.durationSeconds * 1000 : undefined;
      if (step.type === "orbit") {
        if (step.targetUrl) await playCameraOrbit(step.targetUrl, durationMs, step.framing ?? "full");
      } else if (step.type === "cut-to") {
        if (step.targetUrl) await playCameraCutTo(step.targetUrl, durationMs);
      } else {
        await playCameraMove(step.type, durationMs);
      }
    }
    return { cameraId, startPos, startQuat };
  }

  // THÊM (phản hồi thật user: chuỗi camera thường chạy NGAY SAU KHI vừa đặt nhân vật trong cùng 1 lượt AI
  // dàn cảnh — nhân vật vừa addCharacterAt xong CHƯA CHẮC đã tải model .glb xong, group của họ CHƯA tồn
  // tại thật trong scene, orbit/cut-to gọi findCharacterGroupByUrl sẽ null và âm thầm bỏ qua bước đó —
  // đúng loại lỗi race-condition đã gặp + đã fix 1 lần cho setCharacterMotionWhenReady, áp dụng lại CHÍNH
  // XÁC cùng 1 kiểu chờ (polling theo motionMixersRef, deadline 5s) nhưng chờ ĐỦ cho MỌI targetUrl xuất
  // hiện trong chuỗi, không chỉ 1 nhân vật.
  function playCameraSequenceWhenReady(steps: CameraSequenceStep[]): Promise<CameraSequenceRecord | null> {
    // SỬA (phản hồi thật user: "khi xem lại vẫn không có camera" — trước đây việc "đảm bảo có camera"
    // nằm ở ThreeDBuilderClient.tsx, dựa vào state `cameraActive` (báo ngược bất đồng bộ qua
    // onCamerasChanged) — không tin cậy 100% vì có thể lệch nhịp với trạng thái THẬT của scene. Chuyển
    // hẳn việc này vào ĐÂY, đọc TRỰC TIẾP scene.children (sự thật tuyệt đối, không qua state trung gian
    // nào) — còn 0 camera thật sự thì tự tạo 1 camera "Front medium" mặc định TRƯỚC khi chạy chuỗi, luôn
    // đảm bảo có cái để orbit/cut-to/dolly... thao tác lên, bất kể lịch sử trước đó thế nào.
    const scene = sceneRef.current;
    if (scene && !scene.children.some((c) => c.userData.isCameraObject === true)) {
      setCameraView(0, 0, 2, "Front medium");
    }
    const neededUrls = Array.from(new Set(steps.map((s) => s.targetUrl).filter((u): u is string => !!u)));
    const deadline = performance.now() + 5000;
    return new Promise<CameraSequenceRecord | null>((resolve) => {
      const tryRun = () => {
        const allReady = neededUrls.every((u) => motionMixersRef.current.get(u));
        if (allReady || performance.now() >= deadline) {
          playCameraSequence(steps).then(resolve);
          return;
        }
        requestAnimationFrame(tryRun);
      };
      tryRun();
    });
  }

  // THÊM (phản hồi thật user: "làm thật Timeline" — tính TOÀN BỘ tư thế camera tại 1 mốc giây BẤT KỲ trong
  // chuỗi, THUẦN TUÝ theo công thức (không chạy requestAnimationFrame, không phụ thuộc camera đang đứng ở
  // đâu lúc gọi) — dùng khi kéo playhead timeline, cho kết quả xác định (deterministic), scrub tới lui bao
  // nhiêu lần cũng ra đúng 1 kết quả cho cùng 1 mốc giây, không bị trôi/lệch dần qua nhiều lần scrub. Phải
  // "chạy nhanh" qua các bước ĐÃ XONG trước mốc giây đó để có đúng điểm xuất phát cho bước ĐANG chứa mốc đó
  // (đặc biệt "cut-to" cần biết tâm mục tiêu của bước orbit/cut-to NGAY TRƯỚC nó, y hệt logic
  // cameraSequenceLastTargetRef ở playCameraCutTo, nhưng tính cục bộ trong hàm này, không đụng ref dùng
  // chung cho chế độ phát LIVE).
  // SỬA (phản hồi thật user, prompt điện ảnh thật: "20 giây", timing riêng từng giai đoạn 4/7/3/6 giây —
  // không phải lúc nào cũng dùng đúng thời lượng mặc định) — ưu tiên `durationSeconds` của CHÍNH bước đó
  // (khách/AI đã chỉ định rõ) nếu có, chỉ rơi về mặc định cố định khi bước đó KHÔNG khai báo thời lượng
  // riêng (xem comment ở SYSTEM_PROMPT route ai-scene-plan: AI chỉ điền durationSeconds khi khách nêu rõ
  // mốc giây, không tự bịa).
  function getCameraStepDurationSec(step: CameraSequenceStep): number {
    if (step.durationSeconds !== undefined) return step.durationSeconds;
    if (step.type === "orbit") return 5;
    if (step.type === "cut-to") return 0.3; // "cắt cảnh" tức thời mặc định — vẫn cho 1 khoảng nhỏ để có chỗ hiển thị/scrub trên timeline
    return CAMERA_MOVE_DURATION_MS / 1000;
  }
  function resolveOrbitTargetCenter(targetUrl: string, framing: "full" | "upper" = "full"): THREE.Vector3 | null {
    const g = findCharacterGroupByUrl(targetUrl);
    if (!g) return null;
    const c = g.position.clone();
    c.y += characterHeightUnits * resolveOrbitFraming(framing).heightFrac;
    return c;
  }
  function computeSimpleStepPose(type: string, basePos: THREE.Vector3, baseQuat: THREE.Quaternion, t: number): { pos: THREE.Vector3; quat: THREE.Quaternion } {
    const scratch = new THREE.Object3D();
    scratch.position.copy(basePos);
    scratch.quaternion.copy(baseQuat);
    const te = easeInOutCubic(t);
    switch (type) {
      case "tilt-up":
        scratch.rotateX(te * TILT_ANGLE);
        break;
      case "tilt-down":
        scratch.rotateX(-te * TILT_ANGLE);
        break;
      case "pan-left":
        scratch.rotateY(te * PAN_ANGLE);
        break;
      case "pan-right":
        scratch.rotateY(-te * PAN_ANGLE);
        break;
      case "crane-up":
        scratch.position.y = basePos.y + te * CRANE_DIST;
        break;
      case "crane-down":
        scratch.position.y = Math.max(0.05, basePos.y - te * CRANE_DIST);
        break;
      case "dolly-in": {
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(baseQuat);
        scratch.position.addScaledVector(fwd, te * DOLLY_DIST);
        break;
      }
      case "static":
      default:
        break;
    }
    return { pos: scratch.position.clone(), quat: scratch.quaternion.clone() };
  }
  function computeOrbitStepPose(
    basePos: THREE.Vector3,
    targetCenter: THREE.Vector3,
    t: number,
    framing: "full" | "upper" = "full",
    targetUrl?: string
  ): { pos: THREE.Vector3; quat: THREE.Quaternion } {
    const { radiusScale } = resolveOrbitFraming(framing);
    const dx = basePos.x - targetCenter.x;
    const dz = basePos.z - targetCenter.z;
    const baseRadius = Math.max(0.3, Math.hypot(dx, dz) * radiusScale);
    const startAngle = Math.atan2(dz, dx);
    const angle = startAngle + t * Math.PI * 2;
    // Né vật cản y hệt bản sống (playCameraOrbit) — tính lại profile mỗi lần gọi (dùng cho scrub timeline,
    // không lưu cache qua lại giữa các lần gọi vì vật cản có thể đã bị kéo đi chỗ khác giữa 2 lần scrub).
    const radius = targetUrl ? sampleOrbitRadiusProfile(buildOrbitRadiusProfile(targetCenter, baseRadius, getOrbitObstacles(targetUrl)), angle) : baseRadius;
    const camHeight = framing === "upper" ? targetCenter.y : basePos.y;
    const pos = new THREE.Vector3(targetCenter.x + radius * Math.cos(angle), camHeight, targetCenter.z + radius * Math.sin(angle));
    const scratch = new THREE.Object3D();
    scratch.position.copy(pos);
    orientCameraGroupAt(scratch, targetCenter);
    return { pos, quat: scratch.quaternion.clone() };
  }
  // SỬA (cùng lý do ở playCameraCutTo — khách muốn "cut-to" mượt dần theo thời gian, không cắt khô khốc) —
  // nhận thêm baseQuat + t, lerp vị trí/slerp góc quay từ tư thế NGAY TRƯỚC bước này tới tư thế đích tính
  // sẵn, y hệt công thức animation thật của playCameraCutTo.
  function computeCutToStepPose(
    basePos: THREE.Vector3,
    baseQuat: THREE.Quaternion,
    targetCenter: THREE.Vector3,
    prevTargetCenter: THREE.Vector3 | null,
    t: number
  ): { pos: THREE.Vector3; quat: THREE.Quaternion } {
    const endPos = prevTargetCenter ? targetCenter.clone().add(basePos.clone().sub(prevTargetCenter)) : basePos.clone();
    const scratch = new THREE.Object3D();
    scratch.position.copy(endPos);
    orientCameraGroupAt(scratch, targetCenter);
    const endQuat = scratch.quaternion.clone();
    const te = easeInOutCubic(t);
    const pos = basePos.clone().lerp(endPos, te);
    const quat = baseQuat.clone().slerp(endQuat, te);
    return { pos, quat };
  }
  function computeCameraSequenceStateAtTime(
    startPos: THREE.Vector3,
    startQuat: THREE.Quaternion,
    steps: CameraSequenceStep[],
    elapsedSeconds: number
  ): { pos: THREE.Vector3; quat: THREE.Quaternion } {
    let basePos = startPos.clone();
    let baseQuat = startQuat.clone();
    let prevTargetCenter: THREE.Vector3 | null = null;
    let remaining = Math.max(0, elapsedSeconds);
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const dur = getCameraStepDurationSec(step);
      const isLastStep = i === steps.length - 1;
      const targetCenter = step.targetUrl ? resolveOrbitTargetCenter(step.targetUrl, step.framing ?? "full") : null;
      const withinThisStep = remaining < dur || isLastStep;
      const t = dur > 0 ? Math.min(1, remaining / dur) : 1;
      let result: { pos: THREE.Vector3; quat: THREE.Quaternion };
      if (step.type === "orbit" && targetCenter) result = computeOrbitStepPose(basePos, targetCenter, t, step.framing ?? "full", step.targetUrl);
      else if (step.type === "cut-to" && targetCenter) result = computeCutToStepPose(basePos, baseQuat, targetCenter, prevTargetCenter, t);
      else result = computeSimpleStepPose(step.type, basePos, baseQuat, t);
      if (withinThisStep) return result;
      basePos = result.pos;
      baseQuat = result.quat;
      if (targetCenter) prevTargetCenter = targetCenter;
      remaining -= dur;
    }
    return { pos: basePos, quat: baseQuat };
  }
  // Áp DUY NHẤT 1 lần (không animation) — khách kéo playhead timeline qua "dải" camera đã ghi lại thì gọi
  // hàm này, đồng bộ y hệt hiệu ứng syncPreviewCamFrom/attachTranslateHandle/reportCameraTransform mà
  // playCameraMove/Orbit/CutTo đã làm mỗi khung hình, chỉ khác là tính 1 lần cho ĐÚNG mốc giây yêu cầu.
  function setCameraSequenceAtTime(
    cameraId: string,
    startPos: { x: number; y: number; z: number },
    startQuat: { x: number; y: number; z: number; w: number },
    steps: CameraSequenceStep[],
    elapsedSeconds: number
  ) {
    const group = findCameraGroup(cameraId);
    if (!group) return;
    const basePos = new THREE.Vector3(startPos.x, startPos.y, startPos.z);
    const baseQuat = new THREE.Quaternion(startQuat.x, startQuat.y, startQuat.z, startQuat.w);
    const { pos, quat } = computeCameraSequenceStateAtTime(basePos, baseQuat, steps, elapsedSeconds);
    group.position.copy(pos);
    group.quaternion.copy(quat);
    syncPreviewCamFrom(group);
    if (attachedGroupRef.current === group) {
      attachTranslateHandle(group);
      reportCameraTransform(group);
    }
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel camera đầy đủ) — chọn 1 camera THEO ĐÚNG ID (từ dropdown
  // panel, khác bấm trực tiếp trong khung 3D nhưng dùng chung selectCharacter bên dưới).
  function selectCameraById(id: string) {
    const group = findCameraGroup(id);
    if (group) selectCharacter(group);
  }
  // SỬA (phản hồi thật user, panel camera: nút "Enter camera view" cũng nằm trong panel bên phải, không
  // chỉ overlay nổi trong khung 3D) — chọn ĐÚNG id xong vào thẳng camera view, gộp 2 bước làm 1.
  function enterCameraViewById(id: string) {
    const group = findCameraGroup(id);
    if (group) {
      selectCharacter(group);
      enterCameraView(group);
    }
  }
  function renameCamera(id: string, name: string) {
    const group = findCameraGroup(id);
    if (!group) return;
    group.userData.cameraName = name;
    reportCamerasList();
  }
  function setCameraTransform(
    id: string,
    t: Partial<{ worldX: number; worldY: number; worldZ: number; rotationXDeg: number; rotationYDeg: number; rotationZDeg: number }>
  ) {
    const group = findCameraGroup(id);
    if (!group) return;
    if (t.worldX !== undefined) group.position.x = t.worldX;
    if (t.worldY !== undefined) group.position.y = t.worldY;
    if (t.worldZ !== undefined) group.position.z = t.worldZ;
    const lookAt = group.userData.lookAt as THREE.Vector3 | undefined;
    if (lookAt) {
      // SỬA (phản hồi thật user: "camera đã nhắm 1 điểm thì đổi vị trí vẫn phải tiếp tục nhắm đúng điểm
      // đó") — đổi Position xong XOAY LẠI NGAY theo Look-at hiện có, bỏ qua mọi rotationDeg truyền kèm
      // (panel bên cha nên disable Rotation field trong trường hợp này — xem CameraTransformInfo.hasLookAt).
      orientCameraGroupAt(group, lookAt);
    } else {
      if (t.rotationXDeg !== undefined) group.rotation.x = THREE.MathUtils.degToRad(t.rotationXDeg);
      if (t.rotationYDeg !== undefined) group.rotation.y = THREE.MathUtils.degToRad(t.rotationYDeg);
      if (t.rotationZDeg !== undefined) group.rotation.z = THREE.MathUtils.degToRad(t.rotationZDeg);
    }
    if (attachedGroupRef.current === group) attachTranslateHandle(group);
    syncPreviewCamFrom(group);
    reportCameraTransform(group);
  }
  function setCameraLens(id: string, lens: Partial<{ focalLengthMm: number; aspect: number }>) {
    const group = findCameraGroup(id);
    if (!group) return;
    if (lens.focalLengthMm !== undefined) group.userData.focalLengthMm = Math.max(8, lens.focalLengthMm);
    if (lens.aspect !== undefined) group.userData.aspect = Math.max(0.1, lens.aspect);
    syncPreviewCamFrom(group);
    reportCameraTransform(group);
  }
  function setCameraLookAt(id: string, point: { x: number; y: number; z: number } | null) {
    const group = findCameraGroup(id);
    if (!group) return;
    // SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select target") — hàm này là
    // đường "Free point" (gõ tay X/Y/Z hoặc tắt hẳn Look-at) — LUÔN bỏ ràng buộc đang nhắm theo 1 nhân vật
    // cụ thể (nếu có, xem setCameraLookAtTarget — đường DUY NHẤT gán lookAtTargetUrl), kể cả khi point có
    // giá trị — tránh dropdown "Select target" còn hiện tên nhân vật cũ trong khi X/Y/Z đã bị sửa tay lệch
    // khỏi vị trí thật của nhân vật đó.
    group.userData.lookAtTargetUrl = undefined;
    if (point) {
      const target = new THREE.Vector3(point.x, point.y, point.z);
      group.userData.lookAt = target;
      orientCameraGroupAt(group, target);
    } else {
      group.userData.lookAt = undefined;
    }
    if (attachedGroupRef.current === group) attachTranslateHandle(group);
    syncPreviewCamFrom(group);
    reportCameraTransform(group);
  }
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select target" dropdown +
  // "Select from viewport" — thay vì CHỈ gõ tay X/Y/Z) — nhắm camera vào ĐÚNG vị trí HIỆN TẠI của 1 nhân
  // vật/camera khác (tra theo url), ghi nhớ lại targetUrl này (group.userData.lookAtTargetUrl) để panel
  // biết hiện đúng lựa chọn + (sau này) để tính năng "Follow" biết phải bám theo ai. targetUrl=null nghĩa
  // là chuyển về "Free point" — GIỮ NGUYÊN toạ độ lookAt hiện có (không tắt hẳn Look-at như setCameraLookAt
  // point=null), chỉ bỏ ràng buộc theo nhân vật, cho gõ tay X/Y/Z tự do từ đây.
  function setCameraLookAtTarget(id: string, targetUrl: string | null) {
    const group = findCameraGroup(id);
    if (!group) return;
    if (!targetUrl) {
      group.userData.lookAtTargetUrl = undefined;
      reportCameraTransform(group);
      return;
    }
    const targetGroup = findCharacterGroupByUrl(targetUrl) ?? findCameraGroup(targetUrl);
    if (!targetGroup) return;
    const point = targetGroup.position.clone();
    group.userData.lookAt = point;
    group.userData.lookAtTargetUrl = targetUrl;
    orientCameraGroupAt(group, point);
    if (attachedGroupRef.current === group) attachTranslateHandle(group);
    syncPreviewCamFrom(group);
    reportCameraTransform(group);
  }
  // "Select from viewport" của panel Look-at — xem ghi chú đầy đủ ở cameraLookAtPickModeRef.
  function enterCameraLookAtTargetPickMode(cameraId: string) {
    cameraLookAtPickPendingIdRef.current = cameraId;
    cameraLookAtPickModeRef.current = true;
  }

  // SỬA (phản hồi thật user: "xây dựng tính năng Motions") — phát/dừng 1 animation clip cho ĐÚNG nhân vật
  // theo characterUrl (xem motionMixersRef — gắn lúc dựng mannequin, chỉ tồn tại nếu model .glb có sẵn
  // animation). clipName=null nghĩa là dừng hẳn (crossFadeOut về bind pose), không truyền 1 action rỗng.
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Flair" của Mixamo: Overdrive/Arm-Space/Trim/Mirror) —
  // Overdrive/Arm-Space THẬT là tham số của hệ thống RETARGET riêng của Mixamo, chỉ áp dụng được LÚC XUẤT
  // FBX (không có dữ liệu đó trong file .glb đã tải về, không thể chỉnh lại ở runtime Three.js) — đã xác
  // nhận qua AskUserQuestion, chỉ làm 2 phần khả thi thật sự trong web: Trim (cắt đoạn đầu/cuối clip, dùng
  // THREE.AnimationUtils.subclip — tạo 1 AnimationClip CON mới chỉ chứa đúng đoạn khung hình [trimStart,
  // trimEnd] rồi phát clip con đó) và Tốc độ phát (action.timeScale, có sẵn trong Three.js, tương đương ý
  // "Overdrive" làm chuyển động nhanh/chậm hơn). Mirror THẬT (lật trái-phải) xử lý riêng — xem
  // motionMixersRef.mirrorClips, nạp thêm từ Mixamo (bật tuỳ chọn Mirror lúc tải) chứ không suy ra được ở
  // runtime (lật đúng từng khớp xương không đơn giản, Mixamo tự làm khi export).
  const MOTION_FPS = 30; // khớp đúng "Frames per Second: 30" đã chọn lúc tải FBX từ Mixamo (xem DOWNLOAD SETTINGS)
  function setCharacterMotion(
    characterUrl: string,
    clipName: string | null,
    opts?: { speed?: number; trimStart?: number; trimEnd?: number; mirror?: boolean }
  ) {
    const entry = motionMixersRef.current.get(characterUrl);
    if (!entry) return;
    const prevAction = entry.action;
    const prevClipName = entry.clipName;
    const speed = opts?.speed ?? 1;
    const trimStart = Math.max(0, Math.min(1, opts?.trimStart ?? 0));
    const trimEnd = Math.max(trimStart + 0.02, Math.min(1, opts?.trimEnd ?? 1));
    const mirror = opts?.mirror ?? false;
    // SỬA (khác hành vi cũ: trước đây "đã đúng động tác này rồi thì bỏ qua" — giờ VẪN phải cho phép chạy
    // lại khi CHỈ speed/trim/mirror đổi mà clipName giữ nguyên, vì slider Trim/Tốc độ/Mirror gọi lại hàm
    // này với clipName không đổi mỗi lần kéo) — chỉ bỏ qua thật sự khi MỌI tham số đều y hệt lần trước.
    const paramsKey = clipName ? `${clipName}|${speed}|${trimStart}|${trimEnd}|${mirror}` : null;
    if (paramsKey === entry.paramsKey) return;
    // SỬA (phản hồi thật user: "chọn động tác thì tay kéo tắt đi, bấm lại nhân vật thì hiện lại") — CHỈ ẩn
    // gizmo/đóng bảng nổi khi thật sự ĐỔI SANG 1 CLIP KHÁC (prevClipName !== clipName, kể cả đổi sang null
    // = bấm "Dừng") cho ĐÚNG nhân vật đang được chọn (attachedCharacterUrlRef) — KHÔNG đụng tới 2 cờ này
    // khi chỉ chỉnh Tốc độ/Trim/Mirror của ĐÚNG động tác đang phát (clipName giữ nguyên), để gizmo+bảng nổi
    // vẫn giữ nguyên hiện trong lúc đang kéo slider (xem motionPanelOpenRef, bật bởi handlePointerDown lúc
    // bấm lại nhân vật, không phải ở đây).
    const clipChanged = prevClipName !== clipName;
    // SỬA (xem ghi chú đầy đủ ở khai báo frozenPoseUrlsRef) — MỌI lần THẬT SỰ đổi clip (kể cả đổi sang
    // null, vd nút "Dừng") đều gỡ cờ "đóng băng tư thế tuỳ chỉnh" trước — nếu lời gọi này tới từ
    // enterHandPoseMode/applyCustomPose (muốn ĐÓNG BĂNG), chúng sẽ tự add lại NGAY SAU KHI hàm này return,
    // nên thứ tự đó vẫn ra đúng kết quả đóng băng; còn nút "Dừng" bình thường thì KHÔNG add lại gì cả, nên
    // sẽ fade về bind pose đúng như nhãn nút đã ghi, không bị kẹt đóng băng từ 1 phiên chỉnh dáng trước đó.
    if (clipChanged) frozenPoseUrlsRef.current.delete(characterUrl);
    if (!clipName) {
      prevAction?.fadeOut(0.2);
      entry.action = null;
      entry.clipName = null;
      entry.paramsKey = null;
      entry.speed = 1;
      entry.trimStart = 0;
      entry.trimEnd = 1;
      entry.mirror = false;
      if (clipChanged && characterUrl === attachedCharacterUrlRef.current) {
        gizmoSuppressedRef.current = false;
        motionPanelOpenRef.current = false;
      }
      return;
    }
    const sourceClips = mirror ? (entry.mirrorClips ?? entry.clips) : entry.clips;
    const sourceClip = sourceClips.find((c) => c.name === clipName) ?? entry.clips.find((c) => c.name === clipName);
    if (!sourceClip) return;
    const startFrame = Math.round(trimStart * sourceClip.duration * MOTION_FPS);
    const endFrame = Math.round(trimEnd * sourceClip.duration * MOTION_FPS);
    const clip =
      trimStart === 0 && trimEnd === 1
        ? sourceClip
        : THREE.AnimationUtils.subclip(sourceClip, `${clipName}__trim`, startFrame, endFrame, MOTION_FPS);
    const nextAction = entry.mixer.clipAction(clip);
    // SỬA (phản hồi thật user: "chỉnh tốc độ xong nhân vật không cử động nữa, phải tích Mirror mới cử động
    // tiếp mà cử động không đúng") — ROOT CAUSE: khi KHÔNG trim (trimStart=0, trimEnd=1, dùng thẳng
    // sourceClip chứ không tạo subclip mới — xem nhánh `clip = trimStart===0&&trimEnd===1 ? sourceClip :
    // ...` ở trên), `entry.mixer.clipAction(clip)` tra theo (clip, root) — gọi LẠI với ĐÚNG sourceClip y hệt
    // lần trước (chỉ đổi speed, KHÔNG đổi clipName/mirror) trả về CHÍNH XÁC CÙNG 1 AnimationAction instance
    // như prevAction (Three.js cache theo clip uuid). Code CŨ vẫn gọi `nextAction.fadeIn()` RỒI
    // `prevAction?.fadeOut()` ngay sau — vì prevAction === nextAction, dòng fadeOut() GHI ĐÈ LUÔN weight vừa
    // fadeIn(), kéo weight về 0 → nhân vật đứng khựng lại (không phải dừng hẳn — animation vẫn "chạy" bên
    // trong mixer, chỉ là weight=0 nên không thấy cử động gì). Bật Mirror đổi sang sourceClip KHÁC
    // (mirrorClips) nên nextAction lúc đó là 1 action THẬT SỰ khác prevAction, thoát được bug này — nhưng
    // vì prevAction (action cũ, đã bị kẹt dở dang giữa fadeIn/fadeOut) chưa dọn dẹp sạch, crossfade từ 1
    // action nửa-sống-nửa-chết trông "cử động không đúng" (giật/lệch khung hình) đúng như user mô tả. Fix:
    // khi nextAction === prevAction (clip y hệt, chỉ đổi speed/mirror=false lặp lại), CHỈ cập nhật timeScale
    // + đảm bảo đang chạy (play(), KHÔNG reset() để tránh giật về khung hình 0 — giữ nguyên tiến trình đang
    // phát), bỏ hẳn cặp fadeIn/fadeOut tự triệt tiêu nhau; chỉ fade thật khi THỰC SỰ chuyển sang 1 action
    // khác (đổi clip hoặc đổi mirror).
    const sameAction = nextAction === prevAction;
    nextAction.timeScale = speed;
    if (sameAction) {
      nextAction.setEffectiveWeight(1);
      nextAction.paused = false;
      if (!nextAction.isRunning()) nextAction.play();
    } else {
      nextAction.reset().setLoop(THREE.LoopRepeat, Infinity).fadeIn(0.2).play();
      prevAction?.fadeOut(0.2);
    }
    entry.action = nextAction;
    entry.clipName = clipName;
    entry.paramsKey = paramsKey;
    entry.speed = speed;
    entry.trimStart = trimStart;
    entry.trimEnd = trimEnd;
    entry.mirror = mirror;
    if (clipChanged && characterUrl === attachedCharacterUrlRef.current) {
      gizmoSuppressedRef.current = true;
      motionPanelOpenRef.current = false;
    }
  }
  // THÊM (phản hồi thật user: "AI dàn cảnh gán động tác cho nhân vật MỚI thêm có thể bị rớt âm thầm" —
  // handleScenePromptSubmit cũ dùng setTimeout(1200) cố định rồi gọi thẳng setCharacterMotion, trong khi
  // setCharacterMotion tự "if (!entry) return" im lặng nếu model .glb chưa tải xong kịp — mạng chậm hoặc
  // nhiều nhân vật tải cùng lúc hoàn toàn có thể vượt quá 1.2s, khiến động tác AI chọn bị bỏ qua không
  // 1 lỗi nào hiện ra) — bản "chờ sẵn sàng" đúng CÙNG pattern applyPoseDataWhenReady/
  // applyEstimatedPoseWhenReady đã verify hoạt động tốt: polling bằng requestAnimationFrame tới khi nào
  // motionMixersRef có entry của đúng nhân vật này (hoặc hết 5s thì bỏ cuộc, không treo mãi).
  function setCharacterMotionWhenReady(
    characterUrl: string,
    clipName: string | null,
    opts?: { speed?: number; trimStart?: number; trimEnd?: number; mirror?: boolean }
  ) {
    const deadline = performance.now() + 5000;
    const tryApply = () => {
      if (motionMixersRef.current.get(characterUrl)) {
        setCharacterMotion(characterUrl, clipName, opts);
        return;
      }
      if (performance.now() < deadline) requestAnimationFrame(tryApply);
    };
    tryApply();
  }
  // Danh sách tên clip CÓ SẴN cho đúng nhân vật này (rỗng nếu model .glb không có animation nào) — panel
  // "Motions" bên cha dùng để biết có nên hiện nút động tác hay không, không cần đoán trước theo modelUrl.
  function getCharacterMotionNames(characterUrl: string): string[] {
    return motionMixersRef.current.get(characterUrl)?.clips.map((c) => c.name) ?? [];
  }
  // Model của nhân vật này có bản Mirror (lật trái-phải) đi kèm hay không — panel Motions dùng để biết có
  // nên hiện toggle "Mirror" hay không (model cũ trước khi có tính năng này sẽ không có).
  function getCharacterMirrorAvailable(characterUrl: string): boolean {
    return (motionMixersRef.current.get(characterUrl)?.mirrorClips?.length ?? 0) > 0;
  }

  // THÊM (tính năng "Video → 3D Animation", RGB MoCap/GEM-X — xem kế hoạch Phase 1) — tải 1 .glb đã
  // retarget sẵn (script Blender riêng, không phải FBX gốc — browser không có FBXLoader, xem Context trong
  // kế hoạch), lấy animation clip DUY NHẤT trong đó, thêm vào entry.clips của nhân vật (nếu trùng tên clip
  // cũ từ 1 lần gọi trước thì thay thế, không phình danh sách mỗi lần thử lại) rồi gọi setCharacterMotion
  // như mọi động tác khác — tái dùng nguyên crossfade/speed/trim, không viết thêm logic phát riêng.
  const MOCAP_CLIP_NAME = "GEM-X Mocap";
  async function applyMocapAnimation(characterUrl: string, glbUrl: string): Promise<void> {
    const entry = motionMixersRef.current.get(characterUrl);
    if (!entry) throw new Error("Nhân vật chưa sẵn sàng (model chưa tải xong)");
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(glbUrl);
    const clip = gltf.animations[0];
    if (!clip) throw new Error("File animation không có clip nào");
    clip.name = MOCAP_CLIP_NAME;
    entry.clips = [...entry.clips.filter((c) => c.name !== MOCAP_CLIP_NAME), clip];
    setCharacterMotion(characterUrl, MOCAP_CLIP_NAME);
  }

  function applyMocapAnimationWhenReady(characterUrl: string, glbUrl: string): void {
    const deadline = performance.now() + 5000;
    const tryApply = () => {
      if (motionMixersRef.current.get(characterUrl)) {
        applyMocapAnimation(characterUrl, glbUrl).catch((err) => console.error("applyMocapAnimationWhenReady:", err));
        return;
      }
      if (performance.now() < deadline) requestAnimationFrame(tryApply);
    };
    tryApply();
  }

  // THÊM (phản hồi thật user: "xuất file .glb khi nào cần chỉnh sửa thì tải lên 3D app" — sau khi dùng
  // Video → 3D Animation, muốn LƯU LẠI được cả nhân vật (mesh+khung xương) LẪN chuyển động mocap đã áp
  // thành 1 file .glb duy nhất, để sau này tải lên lại (xem importLocalCharacterModel ở ThreeDBuilderClient)
  // và tiếp tục chỉnh sửa — khác hẳn `output_glb_url` của job mocap (chỉ có khung xương trần, không có
  // mesh/hình dáng, xem fbx_to_glb_anim.py) — export này lấy ĐÚNG group nhân vật đang hiển thị thật trong
  // cảnh (mesh + skeleton ở TƯ THẾ/tỉ lệ hiện tại) cùng TẤT CẢ clip đã từng áp (kể cả GEM-X Mocap), không
  // chỉ riêng clip đang phát — tải lên lại sẽ thấy đủ mọi động tác trong panel "Motions" như cũ.
  async function exportCharacterGlb(characterUrl: string): Promise<Blob | null> {
    const group = findCharacterGroupByUrl(characterUrl);
    const entry = motionMixersRef.current.get(characterUrl);
    if (!group) return null;
    // Nhân bản riêng (cloneSkeleton — xử lý đúng SkinnedMesh/skeleton, clone thường của Object3D không làm
    // được) để xoá bớt quả cầu IK (isIKHandle, chỉ có ý nghĩa lúc đang chỉnh dáng tay trong app, xuất ra
    // ngoài vô nghĩa) mà KHÔNG đụng vào group thật đang hiển thị trong cảnh.
    const clone = cloneSkeleton(group) as THREE.Group;
    const toRemove = clone.children.filter((c) => c.userData.isIKHandle === true);
    for (const c of toRemove) clone.remove(c);
    const exporter = new GLTFExporter();
    const animations = entry?.clips ?? [];
    return new Promise((resolve, reject) => {
      exporter.parse(
        clone,
        (result) => {
          if (result instanceof ArrayBuffer) resolve(new Blob([result], { type: "model/gltf-binary" }));
          else resolve(new Blob([JSON.stringify(result)], { type: "application/json" }));
        },
        (err) => reject(err instanceof Error ? err : new Error(String(err))),
        { binary: true, animations, onlyVisible: true }
      );
    });
  }

  // SỬA (phản hồi thật user, video mẫu topview.ai: "khi thanh trượt thời gian trượt qua thời gian chuyển
  // động nhân vật phải dừng" — kéo playhead trên timeline, nhân vật phải hiện ĐÚNG dáng tại đúng mốc giây
  // đó, dừng hẳn khi playhead ra khỏi khoảng gán cho động tác) — ghim action ĐANG CHẠY của nhân vật này vào
  // ĐÚNG mốc thời gian timeInClipS (giây, tính từ lúc clip bắt đầu — cha tự trừ offset motionRangeByChar
  // trước khi gọi), KHÔNG để mixer tự chạy tiếp theo thời gian thật (action.paused=true) — dùng
  // mixer.update(0) để áp pose ngay lập tức mà không làm trôi thời gian của action. % theo clip.duration để
  // vẫn lặp đúng khi timeInClipS vượt quá 1 vòng clip (vd pill dài hơn clip gốc). Không làm gì nếu nhân vật
  // chưa có action nào đang chạy (xem setCharacterMotion ở cha — phải gọi hàm đó gán clip trước).
  function seekCharacterMotion(characterUrl: string, timeInClipS: number) {
    const entry = motionMixersRef.current.get(characterUrl);
    if (!entry || !entry.action) return;
    const dur = entry.action.getClip().duration;
    entry.action.paused = true;
    entry.action.enabled = true;
    entry.action.setEffectiveWeight(1);
    entry.action.time = dur > 0 ? ((timeInClipS % dur) + dur) % dur : 0;
    entry.mixer.update(0);
  }

  // SỬA (phát hiện lúc TEST THẬT trong trình duyệt: characterIKRef rỗng, quả cầu tay cầm không hề xuất
  // hiện dù code không báo lỗi gì — lỗi thật phát hiện: 4 preset mặc định "Nam/Nữ/Thanh niên/Trẻ em" của
  // chính "3D Builder" KHÔNG dùng public/models/man.glb (model em đã mở ra kiểm tra tên khớp ban đầu) mà
  // dùng xbot-female.glb/xbot-male.glb (xem CHARACTER_PRESETS bên ThreeDBuilderClient.tsx) — 2 file này
  // là rig Mixamo chuẩn, tên khớp hoàn toàn khác: "mixamorig:LeftArm"/"mixamorig:LeftForeArm"/
  // "mixamorig:LeftHand" (Mixamo) thay vì "UpperArm.L"/"LowerArm.L"/"Palm.L" (man.glb, model riêng của
  // tính năng ánh sáng/story-video, KHÔNG phải tính năng này đang nhắm tới) — tìm theo DANH SÁCH tên khả
  // dĩ, thử lần lượt tới khi khớp, thay vì tin chắc 1 quy ước duy nhất. Model khác (vd admin tự thêm qua
  // app/admin/character-models) dùng quy ước khác hẳn 2 cái này thì buildArmIK trả về null, bỏ qua lặng
  // lẽ — không chặn các nhân vật khác trong cảnh.
  function findBoneIndexByNames(skeleton: THREE.Skeleton, candidates: string[]): number {
    for (const name of candidates) {
      const idx = skeleton.bones.findIndex((b) => b.name === name);
      if (idx >= 0) return idx;
    }
    return -1;
  }
  // SỬA (phản hồi thật user: "làm thêm khớp ngón tay") — góc xoay (quanh trục Z cục bộ của từng đốt, xem
  // setHandGrip) lúc "nắm chặt" (grip=1): 4 ngón trỏ/giữa/áp út/út dùng chung 1 góc vì hướng gắn gần giống
  // nhau, ngón CÁI lệch hẳn hướng so với bàn tay nên cần góc khác hẳn (nhỏ hơn, nếu không sẽ xoay ngón cái
  // lố ra sau thay vì khép vào lòng bàn tay).
  // SỬA (phản hồi thật user, gửi ảnh chụp: "khi nắm vào bị cong ngược") — bản đầu đoán trục xoay là X cục
  // bộ, NHÌN ẢNH một mình tưởng đúng (claw-shape mơ hồ, dễ nhầm) nhưng user test thật thấy ngón cong RA
  // SAU. Verify lại bằng VECTOR THẬT (không đoán bằng mắt nữa): tính pháp tuyến lòng bàn tay = cross(cổ
  // tay→gốc ngón giữa, cổ tay→gốc ngón cái), so dấu (dot product) với hướng đầu ngón di chuyển khi xoay thử
  // — trục X cho kết quả ÂM (ngược hướng lòng bàn tay, đúng y hệt lỗi), trục Z cho kết quả DƯƠNG (đúng
  // hướng lòng bàn tay) — đúng cho CẢ 5 ngón, CẢ 2 tay (trái/phải), không cần bù trừ dấu riêng bên nào.
  // SỬA (phản hồi thật user: "cho các ngón cong vào thêm 1 tý") — tăng góc nắm chặt hết cỡ (grip=1) của 4
  // ngón trỏ/giữa/áp út/út thêm ~18% (1.1 -> 1.3 rad/đốt), ngón cái giữ nguyên (xem THUMB_DELAY ở
  // setHandGrip — ngón cái co trễ hơn, không phải không cử động).
  const FINGER_CURL_CONFIG: { finger: string; angle: number }[] = [
    // SỬA (phản hồi thật user: "ngón cái co lại tạo với các ngón kia 1 góc 45 độ" / "cong xuống cách mu bàn
    // tay 1 góc 45 độ") — đo trực tiếp góc giữa hướng ngón cái và hướng "mu bàn tay" (đã xác nhận hướng lên
    // +Y thế giới ở tư thế T-pose đang test, xem lịch sử sửa) qua nhiều mức góc cong khác nhau — 1.235 rad
    // (= 1.9 * 0.65) cho kết quả CHÍNH XÁC 45.0°, giống hệt nhau cả 2 tay.
    // SỬA (phản hồi thật user: "em đang cho cong lên chứ không phải cong xuống") — đo bằng Y THẬT của đầu
    // ngón cái qua nhiều mức grip: dấu trước đó (-1, từ lần sửa "quay ngược lại" trước) làm Y TĂNG dần (lên
    // mu bàn tay, đúng lỗi user báo) — đảo dấu lại (+1, xem signForSeg) cho Y GIẢM đúng hướng, nhưng góc cũ
    // (1.5 rad) đã lớn QUÁ điểm thấp nhất khiến ngón cái vòng ngược lên lại lúc grip=1 — dò qua nhiều mức
    // góc, Y thấp nhất (đúng "xuống nhiều nhất", KHÔNG vòng ngược lên) rơi đúng ở 0.45 rad, giống hệt 2 tay.
    // SỬA (phản hồi thật user: "ngón cái co vào phải cách lòng bàn tay 1 ít" / "tạo khoảng cách") — đo bằng
    // số liệu thật (khoảng cách đầu ngón cái tới mặt phẳng ngang qua cổ tay, hướng lòng bàn tay): 0.45 rad
    // cho kết quả -0.0017 (gần như chạm, không có khoảng cách) — giảm còn 0.315 rad (= 0.45*0.7) cho khoảng
    // cách dương rõ ràng +0.0115, giống hệt 2 tay.
    // SỬA (phản hồi thật user: "hiện tại ngón cái đang co lại song song với các ngón khác") — đo xác nhận
    // đúng: góc ngón cái/ngón giữa chỉ còn 7.2° (gần như song song), sai so với 45° mong muốn. Dò ĐỒNG THỜI
    // 2 điều kiện (góc ≈45° VÀ hướng xuống đúng lòng bàn tay) thay vì sửa riêng từng cái như các lần trước
    // (đã từng làm hỏng cái này khi sửa cái kia) — dấu xoay đúng là +1 (không phải -1 như các lần trước),
    // kết hợp góc 0.057 rad (= 0.38*0.15) cho ĐÚNG 45.3° VÀ hướng xuống đúng, giống hệt 2 tay.
    // SỬA (phản hồi thật user: "ngón cái phải cong từ phía trước ra phía sau") — đổi trục chính ngón cái
    // sang lateralAxisHandLocal (xem setHandGrip). Test riêng lẻ (chỉ xoay Thumb1, góc +0.3) cho deltaZ=-0.0169
    // (ĐÚNG trước->sau). Nhưng khi gắn dấu "-0.3" vào config này rồi chạy qua full pipeline (áp lên cả 3 khớp
    // ngón cái qua setHandGrip thật), đo lại bằng __dbgThumbZCheck ra deltaZ=+0.0229 (SAI chiều) — vì dấu của
    // chính giá trị angle này nhân thêm 1 lần nữa vào amount*signForSeg trong setHandGrip, nên "-0.3" ở đây
    // thực chất đảo ngược lại dấu đã verify đúng. Đổi thành +0.3 để khớp đúng dấu đã đo.
    { finger: "Thumb", angle: 0.5 },
    { finger: "Index", angle: -1.55 },
    { finger: "Middle", angle: -1.55 },
    { finger: "Ring", angle: -1.55 },
    { finger: "Pinky", angle: -1.55 },
  ];
  // Dựng danh sách đốt ngón tay (bone + dáng bind-pose gốc + góc nắm) cho ĐÚNG 1 bàn tay — gọi cùng lúc
  // với buildLimbIK trong effect "Dựng lại mannequin" (NGAY sau khi skeleton mới vừa clone, còn nguyên
  // bind-pose gốc — xem ghi chú đầy đủ ở FingerSegment về lý do phải chụp bindQuat ĐÚNG lúc này). Chỉ lấy
  // 3 đốt gần bàn tay nhất của mỗi ngón (bỏ đốt móng ngoài cùng — cong thêm đốt đó dễ trông "gãy ngón" hơn
  // là tự nhiên) — ngón nào/đốt nào không khớp tên bone nào đã biết thì bỏ qua lặng lẽ, không chặn cả bàn
  // tay (model thiếu vài đốt vẫn nắm được gần đúng với số đốt tìm thấy).
  // SỬA (phản hồi thật user: "các ngón tay đang co gập về phía ngón cái") — trả thêm trục "bản lề" DUY NHẤT
  // dùng chung cho cả 4 ngón (trừ cái), đo bằng hình học THẬT của bàn tay (đường nối gốc ngón trỏ → gốc
  // ngón út, cả 2 đều là CON TRỰC TIẾP của xương Hand nên lấy thẳng bone.position cục bộ, không cần world
  // matrix/world quaternion gì cả — tự động BẤT BIẾN với tư thế cánh tay, vì luôn đo trong không gian riêng
  // của bàn tay) — đồng thời chụp handRelativeBindQuat cho từng đốt (tích luỹ bindQuat từ đốt 1 tới đốt
  // hiện tại CỦA ĐÚNG NGÓN ĐÓ, không lẫn ngón khác) để setHandGrip quy đổi đúng trục này về từng đốt.
  // SỬA (phản hồi thật user, 2 lần liên tiếp đổi ý "ngón cái phải quay ngược lại" rồi "ngược chiều với các
  // ngón kia") — tự đoán dấu ngón cái bằng ảnh chụp 2 lần đều SAI (lặp đúng bài học đã rút ra: đừng đoán
  // bằng mắt). Lần này tính HẲN 1 trục "bản lề" riêng cho ngón cái bằng hình học thật — giống cách tính
  // trục bản lề 4 ngón kia (index1→pinky1) nhưng ngón cái không có "ngón đối xứng" để lấy đường nối, nên
  // dùng 2 vector THẬT khác: hướng ngón cái trỏ ra (gốc→đầu ngón cái) CHÉO với hướng từ gốc ngón cái sang
  // gốc ngón trỏ (đường ngón cái "sẽ gập tới") — tích có hướng (cross) của 2 vector này LÀ ĐÚNG trục mà
  // khớp yên ngựa ngón cái xoay quanh để khép vào áp sát ngón trỏ (giống hệt cách tính trục bản lề 4 ngón
  // kia, chỉ khác 2 vector tham chiếu vì ngón cái không nằm cùng mặt phẳng với 4 ngón kia).
  function buildFingerRig(
    mesh: THREE.SkinnedMesh,
    side: "L" | "R"
  ): { segments: FingerSegment[]; flexionAxis: THREE.Vector3 | null; thumbAxis: THREE.Vector3 | null; lateralAxis: THREE.Vector3 | null } {
    const skeleton = mesh.skeleton;
    const sideWord = side === "L" ? "Left" : "Right";
    const segments: FingerSegment[] = [];
    let index1Pos: THREE.Vector3 | null = null;
    let pinky1Pos: THREE.Vector3 | null = null;
    let thumbBasePos: THREE.Vector3 | null = null;
    let thumbTipPos: THREE.Vector3 | null = null;
    for (const { finger, angle } of FINGER_CURL_CONFIG) {
      let chainQuat = new THREE.Quaternion();
      let chainPos = new THREE.Vector3();
      for (const segNum of [1, 2, 3]) {
        const idx = findBoneIndexByNames(skeleton, [
          `${finger}.${side}${segNum}`,
          `mixamorig${sideWord}Hand${finger}${segNum}`,
          `mixamorig:${sideWord}Hand${finger}${segNum}`,
        ]);
        if (idx < 0) continue;
        const bone = skeleton.bones[idx];
        // Vị trí đốt này trong không gian CỤC BỘ của xương Hand (tích luỹ qua chuỗi cha-con của ĐÚNG ngón
        // này) — dùng để tính trục bản lề ngón cái bằng hình học thật, không cần world matrix.
        chainPos = chainPos.clone().add(bone.position.clone().applyQuaternion(chainQuat));
        chainQuat = chainQuat.clone().multiply(bone.quaternion);
        // SỬA (phản hồi thật user: "cho các đầu ngón tay không phải ngón cái co thêm 1 chút") — 4 ngón kia
        // (không phải cái): đốt đầu/segNum=3 tăng 1.2x, đốt gốc/giữa giữ 1:1 như cũ vì user chỉ nói "đầu
        // ngón".
        // SỬA (phản hồi thật user: "cho khớp đầu ngón cái cong thêm") — sau khi đã xác nhận đúng trục/chiều
        // (lateralAxisHandLocal, xem setHandGrip), user yêu cầu RIÊNG khớp đầu (segNum=3, đốt gần móng nhất)
        // cong nhiều hơn 2 đốt gốc/giữa — không còn giữ 1:1:1 đồng nhất nữa, đốt đầu x1.4 giống kiểu tapering
        // đã dùng cho 4 ngón kia.
        const segRatio = finger === "Thumb" ? [1, 1.4, 2.4][segNum - 1] : [1, 1, 1.2][segNum - 1];
        segments.push({ bone, bindQuat: bone.quaternion.clone(), curlAngle: angle * segRatio, handRelativeBindQuat: chainQuat.clone() });
        if (segNum === 1 && finger === "Index") index1Pos = bone.position.clone();
        if (segNum === 1 && finger === "Pinky") pinky1Pos = bone.position.clone();
        if (finger === "Thumb" && segNum === 1) thumbBasePos = chainPos.clone();
        if (finger === "Thumb" && segNum === 3) thumbTipPos = chainPos.clone();
      }
    }
    const flexionAxis = index1Pos && pinky1Pos ? new THREE.Vector3().subVectors(index1Pos, pinky1Pos).normalize() : null;
    let thumbAxis: THREE.Vector3 | null = null;
    if (thumbBasePos && thumbTipPos && index1Pos) {
      const thumbDir = new THREE.Vector3().subVectors(thumbTipPos, thumbBasePos).normalize();
      const towardIndex = new THREE.Vector3().subVectors(index1Pos, thumbBasePos).normalize();
      const cross = new THREE.Vector3().crossVectors(thumbDir, towardIndex);
      if (cross.lengthSq() > 1e-8) thumbAxis = cross.normalize();
    }
    // SỬA (phản hồi thật user: "các ngón đã đúng hướng nhưng hơi hướng về phía ngón cái, cho hướng về phía
    // ngón út 1 ít") — trục bản lề chính (flexionAxis) chỉ xử lý hướng cong VÀO/RA lòng bàn tay, không kiểm
    // soát được độ "lệch ngang" (nghiêng về ngón cái hay ngón út) — thêm 1 trục PHỤ vuông góc với CẢ
    // flexionAxis LẪN hướng ngón trỏ chỉ ra (tích có hướng của 2 vector này), dùng để xoay CHỈNH NGANG nhẹ,
    // cộng dồn thêm vào sau góc cong chính trong setHandGrip.
    const lateralAxis =
      flexionAxis && index1Pos ? new THREE.Vector3().crossVectors(flexionAxis, index1Pos).normalize() : null;
    return { segments, flexionAxis, thumbAxis, lateralAxis };
  }
  // SỬA (phản hồi thật user: "làm tiếp khớp hông và khớp cổ") — bản đầu dùng THẲNG xương Hips cho "khớp
  // hông", NHƯNG Hips cũng là cha của CẢ 2 CHÂN trong rig Mixamo — user gửi video quay lại: cúi/nghiêng
  // "hông" kéo luôn 2 CHÂN bay lên theo (nhìn như đang bay/lướt), không phải cúi người tự nhiên (chân phải
  // đứng yên trên sàn). SỬA LẠI: "khớp hông" chuyển sang dùng xương Spine (ngay TRÊN Hips, dưới Spine1) —
  // Spine KHÔNG có chân nào là con (chỉ có cột sống/vai/tay/đầu phía trên), nên cúi/nghiêng/xoay chỉ ảnh
  // hưởng nửa thân trên, 2 chân đứng yên — đúng cảm giác "cúi người tại eo/hông" thật. "Khớp cổ" vẫn dùng
  // Neck như cũ. Cả 2 đều tích luỹ quaternion bind-pose từ GỐC THẬT của skeleton (Hips) xuống tới đúng xương
  // đang xét (Hips→Spine cho hông; Hips→Spine→Spine1→Spine2→Neck cho cổ) — giống hệt cách chainQuat được
  // tích luỹ cho từng ngón tay trong buildFingerRig — để quy đổi đúng trục xoay chung (xem setBodyJointPose)
  // về không gian cục bộ RIÊNG của từng xương.
  function buildBodyJointRig(mesh: THREE.SkinnedMesh): { hipJoint: BodyJointRig | null; neckJoint: BodyJointRig | null } {
    const skeleton = mesh.skeleton;
    const hipIdx = findBoneIndexByNames(skeleton, ["Hips", "mixamorigHips", "mixamorig:Hips"]);
    if (hipIdx < 0) return { hipJoint: null, neckJoint: null };
    const hipBindQuat = skeleton.bones[hipIdx].quaternion.clone();

    const chainNames = ["Spine", "Spine1", "Spine2", "Neck"];
    let chainQuat = hipBindQuat.clone();
    let spineBone: THREE.Bone | null = null;
    let spineRootRelativeBindQuat: THREE.Quaternion | null = null;
    let neckBone: THREE.Bone | null = null;
    for (const name of chainNames) {
      const idx = findBoneIndexByNames(skeleton, [name, `mixamorig${name}`, `mixamorig:${name}`]);
      if (idx < 0) {
        spineBone = null;
        neckBone = null;
        break;
      }
      const bone = skeleton.bones[idx];
      // Nhân quaternion của CHÍNH xương này vào chainQuat TRƯỚC, rồi mới chụp rootRelativeBindQuat — tức
      // rootRelativeBindQuat BAO GỒM LUÔN bindQuat của chính xương đang xét, giống HỆT quy ước
      // handRelativeBindQuat của ngón tay (buildFingerRig cũng nhân bone.quaternion vào chainQuat TRƯỚC khi
      // push segment). Đây là điều kiện BẮT BUỘC để công thức liên hợp trong setBodyJointPose
      // (bone.quaternion = bindQuat * (Q^-1 * R * Q)) thật sự tương đương "áp R như 1 phép xoay thế giới cố
      // định lên trên hướng hiện có của xương" — nếu chụp Q TRƯỚC khi nhân bindQuat của chính xương vào
      // (thiếu 1 bước) thì công thức sẽ SAI, từng bị lỗi 1 lần ngay trong lần sửa này (Q thiếu bindQuat của
      // Spine), phải tự phát hiện lại khi đọc kỹ công thức, chưa kịp lộ ra ngoài UI.
      chainQuat = chainQuat.clone().multiply(bone.quaternion);
      if (name === "Spine") {
        spineBone = bone;
        spineRootRelativeBindQuat = chainQuat.clone();
      }
      if (name === "Neck") neckBone = bone;
    }
    const hipJoint: BodyJointRig | null =
      spineBone && spineRootRelativeBindQuat
        ? { bone: spineBone, bindQuat: spineBone.quaternion.clone(), rootRelativeBindQuat: spineRootRelativeBindQuat }
        : null;
    const neckJoint: BodyJointRig | null = neckBone
      ? { bone: neckBone, bindQuat: neckBone.quaternion.clone(), rootRelativeBindQuat: chainQuat.clone() }
      : null;
    return { hipJoint, neckJoint };
  }
  // SỬA (phản hồi thật user: "làm thêm khớp ngón tay") — áp "độ nắm" (0 = xoè đúng bind-pose gốc, 1 = nắm
  // chặt hết cỡ, có thể truyền số lẻ như 0.5 để nắm hờ) lên ĐÚNG 1 bàn tay — CỘNG DỒN lên bindQuat gốc (xoay
  // thêm curlAngle*amount quanh trục cục bộ của từng đốt, KHÔNG set tuyệt đối) để không phá mất dáng bẻ
  // cổ tay/xoay bàn tay đã có sẵn từ bind-pose model (vd model không cầm tay thẳng hoàn toàn theo trục).
  // SỬA (phản hồi thật user, gửi ảnh chụp: "khi nắm vào bị cong ngược" — ngón tay cong RA SAU thay vì cong
  // VÀO lòng bàn tay) — lỗi thật: đoán nhầm trục xoay là X cục bộ, xác nhận lại bằng phép tính VECTOR THẬT
  // (không đoán bằng mắt nữa — lấy pháp tuyến lòng bàn tay = cross(cổ tay→gốc ngón giữa, cổ tay→gốc ngón
  // cái), so dấu (dot product) với hướng đầu ngón tay di chuyển sau khi xoay thử): trục X cho kết quả ÂM
  // (đầu ngón di chuyển ngược hướng lòng bàn tay — đúng y hệt lỗi user báo), trục Z cho kết quả DƯƠNG (đúng
  // hướng lòng bàn tay) — đúng cho CẢ 5 ngón, CẢ 2 tay, không cần đổi dấu riêng bên nào. Đổi trục X -> Z.
  // SỬA (phản hồi thật user, gửi video quay màn hình: kéo thanh trượt từ đầu tới cuối video — bàn tay
  // KHÔNG đổi GÌ CẢ, y hệt khung hình đầu và khung hình cuối) — lỗi THẬT không phải trục/dấu nữa (đã đo lại
  // bằng vector, code đúng) mà là: nhân vật ĐANG CÓ 1 clip animation (vd "Đứng yên") chạy nền — mỗi khung
  // hình, mixer.update() (xem loop()) ghi đè LẠI quaternion mọi khớp xương clip có keyframe, GỒM CẢ khớp
  // ngón tay (clip mocap full-thân thường keyframe luôn ngón tay dù gần như không động) — setHandGrip vừa
  // set xong quaternion thì NGAY khung hình sau bị mixer đè mất, lặp lại ĐÚNG lớp lỗi "mixer vs tay chỉnh
  // thủ công" đã gặp với IK tay/chân (xem enterHandPoseMode). Dừng hẳn clip TRƯỚC khi áp grip, y hệt cách
  // enterHandPoseMode đã làm — setCharacterMotion(url, null) tự bỏ qua rẻ (no-op) nếu đã dừng sẵn.
  // SỬA (phản hồi thật user: "em có xác định đâu là lòng bàn tay được không" — đúng, bản đo trước ĐÃ SAI:
  // dùng cross(cổ tay->gốc ngón giữa, cổ tay->gốc ngón cái) để suy pháp tuyến lòng bàn tay, nhưng tay trái
  // và tay phải là ẢNH GƯƠNG nhau nên phép cross đó đổi dấu ngược nhau giữa 2 bên — "kiểm chứng" trước đó
  // tình cờ ra cùng 1 kết quả cho cả 2 tay nên tưởng đúng, thật ra phép đo tự nó đã hỏng, không phát hiện
  // được. Đo LẠI bằng cách KHÔNG qua pháp tuyến nào cả — đo thẳng khoảng cách đầu ngón TỚI ĐẦU NGÓN CÁI
  // (nắm tay đúng nghĩa là các ngón khép LẠI GẦN ngón cái hơn, không phụ thuộc quy ước hướng nào, không bị
  // lật dấu do đối xứng gương) — kết quả: trục Z CÙNG DẤU cho ra 2 hướng NGƯỢC NHAU giữa tay trái/phải
  // (đúng với ảnh user gửi: 1 tay cong đúng, 1 tay cong ngược) — cần đảo dấu góc xoay riêng cho 1 bên.
  // SỬA (phản hồi thật user: "các ngón tay đang co gập về phía ngón cái" — đúng, phát hiện thêm 1 lớp lỗi
  // khác: bản trước dùng CHUNG 1 trục cục bộ (0,0,1) riêng của TỪNG xương ngón, nhưng các ngón tay trên rig
  // thật KHÔNG song song tuyệt đối với nhau (xoè nhẹ hình quạt từ bàn tay), nên trục cục bộ (0,0,1) của
  // từng xương ngón trỏ theo hướng KHÁC NHAU trong không gian thế giới thực dù cùng công thức — kết quả
  // ngón nào càng xa ngón trỏ (giữa/áp út/út) càng lệch quỹ đạo, bị "kéo xiên" về phía ngón cái thay vì cong
  // thẳng vào lòng bàn tay. Fix THẬT: không dùng trục cục bộ của từng xương nữa — tính 1 trục xoay DUY NHẤT
  // dùng chung cho cả 4 ngón (trừ cái), lấy THẲNG từ hình học thật của bàn tay lúc bind-pose: đường nối từ
  // khớp gốc ngón trỏ sang khớp gốc ngón út (đường "khớp đốt bàn tay", giống trục bản lề cửa thật mà các
  // ngón tay thật sự cong quanh nó) — rồi quy đổi trục thế giới này về không gian cục bộ RIÊNG của từng
  // xương (qua phép liên hợp quaternion: local = world(bone)^-1 * Rworld * world(bone)) ngay trước khi
  // xoay, đảm bảo CẢ 4 NGÓN cong quanh ĐÚNG 1 trục thật ngoài đời, không còn lệch ngón nào.
  function setHandGrip(characterUrl: string, side: "left" | "right", amount: number) {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return;
    setCharacterMotion(characterUrl, null);
    const rig = side === "left" ? entry.fingerLeft : entry.fingerRight;
    if (rig.length === 0) return;
    // SỬA (phản hồi thật user: "em đã cho ngón tay quay ngược lên mu bàn tay rồi, cần phải quay xuống") —
    // đổi sang trục "bản lề chung" (xem block comment phía trên) làm ĐỔI LUÔN quy ước dấu cũ (dấu đã tune
    // cho trục cục bộ TỪNG xương ngón, nay không còn dùng nữa) — verify lại bằng Y THẬT của đầu ngón tay
    // (lòng bàn tay đã xác nhận hướng xuống -Y ở bind-pose/T-pose, xem câu hỏi trước của user): dấu cũ
    // (left:-1, right:1) làm đầu ngón trỏ di chuyển lên (+Y, ra mu bàn tay — đúng lỗi user báo); đảo NGƯỢC
    // LẠI (left:1, right:-1) verify bằng số đo thật: đầu ngón trỏ di chuyển xuống (-Y, vào đúng lòng bàn
    // tay) ở CẢ 2 tay, độ lớn giống hệt nhau (-0.0340) — vẫn PHẢI phân biệt trái/phải (không gộp chung 1
    // dấu) vì trục bản lề (flexionAxis, đo từ hình học index1→pinky1) tự nó đã đổi dấu theo đối xứng gương
    // giữa 2 tay, nên dấu sideSign bù lại CŨNG phải đổi ngược theo bên để ra cùng 1 hướng vật lý thật.
    const sideSign = side === "left" ? 1 : -1;
    // Trục "bản lề" tính 1 LẦN DUY NHẤT lúc build (xem buildFingerRig), biểu diễn trong không gian CỤC BỘ
    // của xương Hand — BẤT BIẾN với tư thế cánh tay hiện tại (không cần world matrix/IK gì ở đây), nên
    // không cần reset bind-pose/updateMatrixWorld trước khi tính như bản nháp đầu tiên.
    const fallbackAxis = side === "left" ? entry.fingerFlexionAxisLeft : entry.fingerFlexionAxisRight;
    const flexionAxisHandLocal = fallbackAxis ?? new THREE.Vector3(0, 0, 1);
    const Rlocal = new THREE.Quaternion();
    const localDelta = new THREE.Quaternion();
    // SỬA (phản hồi thật user qua 3 vòng: "chỉ ngón cái sai" → "phải quay ngược lại" → "ngược chiều với các
    // ngón kia" — 2 lần tự đoán dấu bằng ảnh chụp cho trục X cục bộ ĐỀU SAI, lặp đúng bài học "đừng đoán
    // bằng mắt") — bỏ HẲN trục X cục bộ đoán mò, tính trục bản lề ngón cái bằng HÌNH HỌC THẬT giống hệt cách
    // đã làm cho 4 ngón kia (xem buildFingerRig/thumbAxis: cross(hướng ngón cái trỏ ra, hướng từ gốc ngón
    // cái sang gốc ngón trỏ) — đúng là trục khớp yên ngựa ngón cái xoay quanh để khép áp vào ngón trỏ) rồi
    // quy đổi qua handRelativeBindQuat y hệt 4 ngón kia. Verify lại bằng Y THẬT của đầu ngón cái (xem
    // __dbgThumbYCheck trong lịch sử sửa): trục này đã TỰ ĐÚNG CHIỀU theo hình học riêng từng bên (không
    // như trục bản lề 4 ngón kia cần sideSign đổi dấu theo bên) — dùng CHUNG 1 dấu +1 cố định cho CẢ 2 TAY
    // (không nhân sideSign) cho kết quả đầu ngón cái di chuyển xuống (-Y, vào lòng bàn tay) giống hệt nhau ở
    // cả 2 bên; nhân thêm sideSign vào sẽ làm 1 bên chạy ngược (đã đo thấy rõ, xem lịch sử sửa).
    const fallbackThumbAxis = side === "left" ? entry.thumbAxisLeft : entry.thumbAxisRight;
    const thumbAxisHandLocal = fallbackThumbAxis ?? new THREE.Vector3(1, 0, 0);
    // SỬA (phản hồi thật user: "các ngón đã đúng hướng nhưng hơi hướng về phía ngón cái, cho hướng về phía
    // ngón út 1 ít") — cộng dồn thêm 1 góc xoay NHỎ quanh trục phụ (lateralAxis, xem buildFingerRig) vào
    // SAU góc cong chính, chỉ áp cho 4 ngón (không áp ngón cái) — dấu (LATERAL_BIAS_SIGN) verify bằng số đo
    // thật, xem lịch sử sửa.
    const fallbackLateralAxis = side === "left" ? entry.lateralAxisLeft : entry.lateralAxisRight;
    const lateralAxisHandLocal = fallbackLateralAxis ?? new THREE.Vector3(0, 1, 0);
    const LATERAL_BIAS_ANGLE = 0.12;
    const THUMB_CLEARANCE_ANGLE = -0.15;
    const Rlateral = new THREE.Quaternion();
    // SỬA (phản hồi thật user: "khi 1 người nắm tay, tốc độ ngón cái luôn chậm hơn các ngón khác, do đó
    // ngón cái luôn nằm NGOÀI ôm lấy các ngón kia — cho ngón cái co lại chậm hơn 1 tý và ôm lấy các ngón
    // kia") — bật lại ngón cái (bỏ cờ khoá THUMB_DISABLED_TEMP trước đó), nhưng KHÔNG dùng chung `amount`
    // với 4 ngón — trễ lại bằng 1 ngưỡng khởi động (THUMB_DELAY): ngón cái đứng yên cho tới khi grip vượt
    // qua ngưỡng này (4 ngón kia đã cong gần hết), sau đó mới bắt đầu cong và đuổi kịp lúc grip=1 — đúng
    // hiệu ứng tay thật: ngón cái luôn "theo sau", khép lại SAU khi các ngón kia đã cong vào, nên nằm ÚP
    // ra ngoài ôm trọn lấy các ngón đã cong trước đó thay vì cong đồng thời cùng lúc.
    const THUMB_DELAY = 0.35;
    const thumbAmount = Math.max(0, (amount - THUMB_DELAY) / (1 - THUMB_DELAY));
    // SỬA (phản hồi thật user: "ngón tay cái phải chuyển động ngược với các ngón khác, do vậy phải cho nó
    // quay ngược lại") — đảo dấu xoay ngón cái (trước là +1 cố định, giờ -1) theo đúng phản hồi trực tiếp.
    // SỬA (phản hồi thật user: "cho các ngón khác co vào đi") — đã xong giai đoạn cô lập quan sát riêng ngón
    // cái (trước đó tạm khoá 4 ngón kia tại bind-pose để dễ quan sát), giờ bỏ hẳn khoá tạm, 4 ngón trỏ/giữa/
    // áp út/út cử động bình thường theo amount như ngón cái.
    for (const seg of rig) {
      const isThumb = seg.bone.name.includes("Thumb");
      // SỬA (phản hồi thật user: "ngón cái phải cong từ phía trước ra phía sau" — đã xác nhận "phía trước"
      // = +Z thế giới bằng cách nhìn mũi giày, "phía sau" = -Z) — đo thử 3 trục đã có (thumbAxis,
      // flexionAxis, lateralAxis) với góc nhỏ 0.3 rad, CHỈ lateralAxis cho kết quả sạch: deltaZ=-0.0169
      // (ĐÚNG hướng trước->sau), deltaY gần như 0 (không ảnh hưởng hướng đã verify trước), CÙNG DẤU +1 cho
      // CẢ 2 TAY (không cần sideSign) — đổi hẳn trục chính của ngón cái từ thumbAxisHandLocal sang
      // lateralAxisHandLocal.
      const axisForSeg = isThumb ? lateralAxisHandLocal : flexionAxisHandLocal;
      const signForSeg = isThumb ? 1 : sideSign;
      const amountForSeg = isThumb ? thumbAmount : amount;
      // SỬA (phản hồi thật user: "ngón cái chỉ nên cong theo 1 chiều thôi, đang cho nó co theo 2 chiều nên
      // hơi bị cong [vẹo]") — bỏ HẲN 3 lớp nghiêng/bẻ phụ đã cộng thêm trước đó (tilt xuống ở gốc, tilt
      // xuống ở đầu, bẻ ngang vào trong ở đầu — mỗi cái quanh 1 trục KHÁC nhau: flexionAxisHandLocal,
      // flexionAxisHandLocal, lateralAxisHandLocal) — cộng dồn nhiều trục khác nhau làm ngón cái cong theo
      // nhiều hướng cùng lúc, nhìn như vặn/vẹo thay vì cong gọn 1 đường cung tự nhiên. Giờ CHỈ còn ĐÚNG 1
      // trục xoay (thumbAxisHandLocal) cho toàn bộ ngón cái — cong 1 chiều duy nhất, dùng segRatio (xem
      // buildFingerRig) để đốt đầu vẫn cong nhiều hơn đốt gốc mà không cần trục phụ nào khác.
      Rlocal.setFromAxisAngle(axisForSeg, seg.curlAngle * amountForSeg * signForSeg);
      if (!isThumb) {
        // SỬA: verify bằng số đo thật (khoảng cách từng đầu ngón tới gốc ngón cái, so sánh CÓ/KHÔNG có bias
        // này) — dấu +1 CỐ ĐỊNH (không nhân sideSign) làm 3/4 ngón (giữa/áp út/út) tăng khoảng cách tới gốc
        // ngón cái (dịch đúng hướng về phía ngón út), ngón trỏ gần như không đổi (lệch rất nhỏ, chấp nhận
        // được vì ngón trỏ vốn gần ngón cái nhất).
        Rlateral.setFromAxisAngle(lateralAxisHandLocal, LATERAL_BIAS_ANGLE * amount);
        Rlocal.multiply(Rlateral);
      } else if (!/3$/.test(seg.bone.name)) {
        // SỬA (phản hồi thật user: "ngón cái đè lên mấy ngón kia, cần khoảng cách xa hơn để khi co vào không
        // bị đè lên mấy ngón kia") — verify bằng số đo thật (khoảng cách đầu ngón cái tới đầu ngón trỏ/giữa ở
        // grip=1, so CÓ/KHÔNG bias): dấu ÂM quanh thumbAxisHandLocal (trục cũ, hiện không còn dùng làm trục
        // cong chính) làm khoảng cách tăng (0.0458→0.0536 tới ngón trỏ, 0.0461→0.0603 tới ngón giữa), dấu
        // DƯƠNG làm khoảng cách GIẢM (đè vào nhiều hơn) — chọn dấu âm, cùng 1 dấu cho cả 2 tay (verify giống
        // hệt kết quả bên trái). Nhân theo thumbAmount để bias tăng dần cùng lúc ngón cái khép lại, không bật
        // đột ngột.
        // SỬA (phản hồi thật user: "cho đầu ngón cái khi nắm vào sát các ngón khác, chỉ đầu ngón cái thôi") —
        // bỏ bias này RIÊNG cho đốt đầu (segNum=3, tên xương kết thúc bằng "3"), chỉ còn áp cho đốt gốc/giữa —
        // đốt đầu giờ chỉ còn đúng góc cong chính, không bị đẩy ra xa nữa nên áp sát vào các ngón khác khi nắm.
        Rlateral.setFromAxisAngle(thumbAxisHandLocal, THUMB_CLEARANCE_ANGLE * amountForSeg);
        Rlocal.multiply(Rlateral);
      }
      // Quy đổi trục "bản lề chung" (không gian Hand) về không gian riêng của ĐỐT này bằng phép liên hợp
      // quaternion qua handRelativeBindQuat (hướng của đốt này SO VỚI Hand, chụp lúc bind-pose) — đảm bảo
      // CẢ 4 NGÓN cong quanh ĐÚNG 1 trục hình học thật, không lệch ngón nào dù các ngón không song song.
      localDelta.copy(seg.handRelativeBindQuat).invert().multiply(Rlocal).multiply(seg.handRelativeBindQuat);
      seg.bone.quaternion.copy(seg.bindQuat).multiply(localDelta);
    }
  }
  // SỬA (phản hồi thật user: "làm tiếp khớp hông và khớp cổ", chọn kiểu "thanh trượt góc xoay") — định nghĩa
  // 3 trục trong không gian CỤC BỘ của xương Hips (gốc chuỗi thân, xem buildBodyJointRig), đo THẬT bằng
  // __dbgTestBodyJointAxis (so deltaX/Y/Z của đỉnh đầu + tay phải khi xoay thử 0.2 rad từng trục) trước khi
  // chốt — phát hiện: xương Hips có bind-rotation đặc thù (quy ước FBX→glTF, bake sẵn lúc export rig) làm
  // trục (1,0,0) giữ ĐÚNG vai trò "phải" (bend quanh trục này ra đúng kết quả cúi/ngửa thật), nhưng (0,1,0)
  // và (0,0,1) bị HOÁN ĐỔI vai trò so với "lên"/"trước" trực giác: xoay quanh (0,1,0) cho kết quả giống
  // NGHIÊNG (roll quanh trục trước thật), xoay quanh (0,0,1) cho kết quả giống XOAY (yaw quanh trục lên
  // thật) — ngược hẳn với tên gọi "trước"/"lên" tưởng tượng ban đầu. Đã đổi tên biến theo ĐÚNG hiệu ứng đo
  // được (BEND_AXIS/LEAN_AXIS/TWIST_AXIS) thay vì theo tên hình học (phải/lên/trước) để khỏi gây hiểu lầm
  // lần sau. Dấu: bend dương → cúi (đỉnh đầu dịch +Z, đúng hướng trước đã xác nhận); lean dùng (0,-1,0) (đảo
  // dấu so với trục đo được (0,1,0)) để dương = nghiêng sang phải nhân vật (+X, đã xác nhận tay phải nằm ở
  // +X so với hông); twist dùng (0,0,1) nguyên dấu vì đã khớp sẵn quy ước dương = xoay mặt sang +X (phải).
  // Cả 3 áp dụng y hệt cho CẢ hip lẫn neck vì neckJoint.rootRelativeBindQuat cũng tích luỹ QUA hipBindQuat
  // (xem buildBodyJointRig) nên thừa hưởng CÙNG 1 kiểu hoán đổi trục — đã verify lại bằng đúng hook trên cho
  // cả 2 khớp, số đo khớp nhau.
  function setBodyJointPose(
    characterUrl: string,
    joint: "hip" | "neck",
    pose: { lean: number; bend: number; twist: number }
  ) {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return;
    const rig = joint === "hip" ? entry.hipJoint : entry.neckJoint;
    if (!rig) return;
    setCharacterMotion(characterUrl, null);
    const BEND_AXIS = new THREE.Vector3(1, 0, 0);
    const LEAN_AXIS = new THREE.Vector3(0, -1, 0);
    const TWIST_AXIS = new THREE.Vector3(0, 0, 1);
    const Rbend = new THREE.Quaternion().setFromAxisAngle(BEND_AXIS, pose.bend);
    const Rtwist = new THREE.Quaternion().setFromAxisAngle(TWIST_AXIS, pose.twist);
    const Rlean = new THREE.Quaternion().setFromAxisAngle(LEAN_AXIS, pose.lean);
    const Rcombined = Rtwist.clone().multiply(Rbend).multiply(Rlean);
    const localDelta = new THREE.Quaternion()
      .copy(rig.rootRelativeBindQuat)
      .invert()
      .multiply(Rcombined)
      .multiply(rig.rootRelativeBindQuat);
    rig.bone.quaternion.copy(rig.bindQuat).multiply(localDelta);
  }
  // SỬA (phản hồi thật user qua 2 vòng, gửi ảnh chụp cả 2 lần: "điểm chỉnh khuỷu tay không ở đúng vị trí"
  // rồi "chưa đúng" — lần 1 đẩy dọc trục cánh tay (trùng bàn tay), lần 2 đẩy vuông góc nhưng vẫn đủ xa
  // (0.07-0.18) để mắt thường thấy quả cầu "lơ lửng" tách khỏi khớp, không "dính" vào tay áo) — bỏ HẲN mọi
  // phép tính hướng/khoảng cách, làm Y HỆT cách bàn tay (targetDummy) đã làm từ đầu: đặt THẲNG tại vị trí
  // khuỷu tay, KHÔNG lệch chút nào (offset = 0) — đảm bảo luôn trông "gắn liền" tuyệt đối vào khớp, giống
  // hệt quả cầu bàn tay luôn trông dính vào cổ tay. Tác dụng phụ ăn may: 2 điểm trùng nhau (elbow==pole)
  // khiến solveArmIK tính góc vặn = 0 (đúng ý "mặc định không vặn gì cả", xem solveArmIK) — không cần so
  // sánh trục vai→tay gì nữa.
  function computeDefaultPoleLocalPos(group: THREE.Group, elbowBone: THREE.Bone): THREE.Vector3 {
    const elbowWorld = elbowBone.getWorldPosition(new THREE.Vector3());
    return group.worldToLocal(elbowWorld);
  }
  // SỬA (phản hồi thật user, gửi ảnh: "khi cho nhân vật ngồi các điểm chỉnh cử động không đúng vị trí, lên
  // rất khó chỉnh" — xác nhận: bật "Chỉnh dáng toàn thân (IK)" ngay sau khi áp 1 Motion (vd "Ngồi") thì các
  // quả cầu tay cầm (targetDummy/handleMesh/poleDummy/poleHandleMesh) vẫn đứng ở vị trí BIND POSE lúc dựng
  // nhân vật (tính 1 lần khi tạo, xem buildLimbIK) — vì Motion chạy qua AnimationMixer, bỏ qua HẲN hệ
  // thống IK dummy này, nên dummy không tự biết khớp đã di chuyển sang dáng ngồi. Trước đây CHỈ effect
  // "Dựng lại mannequin" mới đồng bộ lại dummy theo đúng dáng hiện tại (xem khối "oldSnap" ở trên, dùng
  // khi khôi phục dáng TAY đã lưu dở) — enterHandPoseMode (bật từ Motion, không phải từ dáng tay đã lưu)
  // chưa từng gọi đồng bộ này. Tách logic đó ra hàm dùng chung, gọi thêm ở đây NGAY sau khi dừng Motion.
  function syncIKHandlesToCurrentPose(characterUrl: string) {
    const group = findCharacterGroupByUrl(characterUrl);
    const ik = characterIKRef.current.get(characterUrl);
    if (!group || !ik) return;
    group.updateMatrixWorld(true);
    for (const limb of [ik.left, ik.right, ik.legLeft, ik.legRight]) {
      const effectorWorldPos = limb.effectorBone.getWorldPosition(new THREE.Vector3());
      const localPos = group.worldToLocal(effectorWorldPos.clone());
      limb.targetDummy.position.copy(localPos);
      limb.targetDummy.updateMatrixWorld(true);
      limb.handleMesh.position.copy(localPos);
      const poleLocalPos = computeDefaultPoleLocalPos(group, limb.linkBones[0]);
      limb.poleDummy.position.copy(poleLocalPos);
      limb.poleDummy.updateMatrixWorld(true);
      limb.poleHandleMesh.position.copy(poleLocalPos);
    }
  }
  // Dựng 1 chuỗi IK (khớp gốc+khớp giữa -> khớp cuối) cho ĐÚNG 1 bên của 1 nhân vật — gọi lại MỖI LẦN effect
  // "Dựng lại mannequin" chạy (vì cloneSkeleton tạo ra các Bone instance HOÀN TOÀN MỚI mỗi lần, tham chiếu
  // cũ trong characterIKRef sẽ trỏ vào bone đã bị gỡ khỏi scene) — null nếu model này không khớp bất kỳ
  // quy ước tên khớp nào đã biết.
  // SỬA (phản hồi thật user: "tiếp tục làm khớp chân") — đổi tên buildArmIK -> buildLimbIK + thêm tham số
  // `limb` (trước đây hardcode luôn là tay) — DÙNG CHUNG đúng 1 hàm cho cả tay (vai/khuỷu/cổ tay) lẫn chân
  // (háng/đầu gối/cổ chân), chỉ khác bộ tên khớp thử theo quy ước man.glb/Mixamo và tag userData.ikLimb để
  // pickIKHandleAt/applyIKHandDrag biết phải tra đúng entry nào (left/right cho tay, legLeft/legRight cho
  // chân — xem characterIKRef). Toàn bộ phần còn lại (giải CCD, pole target, quả cầu bấm/kéo) giữ nguyên Y
  // HỆT logic tay cũ, không có gì đặc thù riêng cho chân cần xử lý khác.
  function buildLimbIK(mesh: THREE.SkinnedMesh, group: THREE.Group, limb: "arm" | "leg", side: "L" | "R"): ArmIKEntry | null {
    const skeleton = mesh.skeleton;
    // SỬA (phát hiện lúc TEST THẬT: đọc JSON thô trong file .glb thấy tên "mixamorig:LeftArm" có dấu hai
    // chấm, nhưng bone THẬT trong skeleton sau khi GLTFLoader xử lý lại KHÔNG có dấu hai chấm
    // ("mixamorigLeftArm") — kiểm tra trực tiếp bằng console lúc chạy mới phát hiện ra, đọc file JSON thô
    // không đủ tin cậy. Thử CẢ 2 dạng (có/không dấu hai chấm) để an toàn hơn, phòng model khác xử lý khác.
    const sideWord = side === "L" ? "Left" : "Right";
    const upperIdx =
      limb === "arm"
        ? findBoneIndexByNames(skeleton, [`UpperArm.${side}`, `mixamorig${sideWord}Arm`, `mixamorig:${sideWord}Arm`])
        : findBoneIndexByNames(skeleton, [`UpperLeg.${side}`, `mixamorig${sideWord}UpLeg`, `mixamorig:${sideWord}UpLeg`]);
    const lowerIdx =
      limb === "arm"
        ? findBoneIndexByNames(skeleton, [`LowerArm.${side}`, `mixamorig${sideWord}ForeArm`, `mixamorig:${sideWord}ForeArm`])
        : findBoneIndexByNames(skeleton, [`LowerLeg.${side}`, `mixamorig${sideWord}Leg`, `mixamorig:${sideWord}Leg`]);
    const palmIdx =
      limb === "arm"
        ? findBoneIndexByNames(skeleton, [`Palm.${side}`, `mixamorig${sideWord}Hand`, `mixamorig:${sideWord}Hand`])
        : findBoneIndexByNames(skeleton, [`Foot.${side}`, `mixamorig${sideWord}Foot`, `mixamorig:${sideWord}Foot`]);
    if (upperIdx < 0 || lowerIdx < 0 || palmIdx < 0) return null;
    const palmBone = skeleton.bones[palmIdx];
    // SỬA (bài học cũ lặp lại nhiều lần trong file này: raycast/vị trí tưởng đúng nhưng matrixWorld chưa
    // kịp cập nhật vì vừa add/sửa object, chưa qua khung hình render nào) — ép cập nhật matrixWorld của
    // CẢ group lẫn palmBone trước khi đọc world position, đảm bảo đúng ngay cả khi gọi ngay sau khi vừa
    // group.add(model) (chưa có lần render nào xen giữa).
    group.updateMatrixWorld(true);
    const palmWorldPos = palmBone.getWorldPosition(new THREE.Vector3());
    const localPos = group.worldToLocal(palmWorldPos.clone());
    // SỬA (lỗi THẬT phát hiện lúc test: từ 2 nhân vật trở lên, CẢ 2 đều co rúm lại thành hình nhỏ xíu —
    // bisect từng dòng xác nhận ĐÚNG nguyên nhân là push thêm bone giả vào skeleton.bones/boneInverses
    // để làm "đích" cho CCDIKSolver, dù cách làm này tưởng chừng an toàn qua test 1 nhân vật, lại gây hỏng
    // skinning khi có từ 2 SkinnedMesh trở lên dùng chung template — cơ chế chính xác chưa rõ (có thể liên
    // quan tới cách three.js tính lại kích thước boneTexture/shader define), nhưng bisect từng dòng xác
    // nhận chắc chắn thủ phạm, không đoán. Bỏ HẲN CCDIKSolver — tự viết lại ĐÚNG công thức CCD của nó
    // (xem solveArmIK bên dưới, chép lại nguyên vẹn thuật toán từ node_modules/three/examples/jsm/
    // animation/CCDIKSolver.js) nhưng chạy trực tiếp trên THAM CHIẾU bone/target, không cần "đích" phải
    // là 1 index hợp lệ trong skeleton.bones — targetDummy giờ là Object3D thường, không đụng gì tới
    // skeleton của mesh.
    const targetDummy = new THREE.Object3D();
    targetDummy.position.copy(localPos);
    group.add(targetDummy);
    targetDummy.updateMatrixWorld(true);
    // SỬA (phản hồi thật user: "điểm tròn chỉnh màu cam bé thôi, hiện đang to quá") — thu nhỏ bán kính
    // 0.045 -> 0.025 (gần bằng chấm tròn của path, xem sphereGeo trong rebuildPathVisual).
    // SỬA LẦN 2 (phản hồi thật user: "cho nút chỉnh tư thế tay chân nhỏ thôi") — giờ có tới 4 quả cầu này
    // (2 tay + 2 chân) cùng hiện 1 lúc, thu nhỏ tiếp 0.025 -> 0.014 cho đỡ choán chỗ, vẫn đủ lớn để bấm/
    // kéo trúng.
    const geo = ikHandleGeoRef.current ?? (ikHandleGeoRef.current = new THREE.SphereGeometry(0.014, 12, 12));
    const mat =
      ikHandleMatRef.current ?? (ikHandleMatRef.current = new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false }));
    const handleMesh = new THREE.Mesh(geo, mat);
    handleMesh.renderOrder = 11;
    handleMesh.position.copy(localPos);
    handleMesh.userData.isIKHandle = true;
    handleMesh.userData.characterUrl = group.userData.characterUrl as string;
    handleMesh.userData.ikLimb = limb;
    handleMesh.userData.ikSide = side === "L" ? "left" : "right";
    handleMesh.userData.ikPart = "hand";
    handleMesh.visible = group.userData.characterUrl === poseEditCharacterUrlRef.current;
    group.add(handleMesh);
    // SỬA (phản hồi thật user: "tạo thêm 1 điểm khuỷu tay được không") — điểm "pole target" riêng, quả cầu
    // nhỏ màu cyan (phân biệt với quả cầu tay màu cam) đặt tại poleDummy — xem computeDefaultPoleLocalPos/
    // solveArmIK.
    const upperBone = skeleton.bones[upperIdx];
    const lowerBone = skeleton.bones[lowerIdx];
    // THÊM (tính năng "tạo dáng từ ảnh") — chụp dáng bind-pose GỐC của 2 xương NGAY tại đây, trước khi
    // bất kỳ IK/pose nào từng áp (group vẫn ở matrix bind-pose gốc lúc này — xem ghi chú đầy đủ ở
    // ArmIKEntry.upperRootRelativeBindQuat về lý do dùng getWorldQuaternion thay vì dò tên xương cha).
    group.updateMatrixWorld(true);
    const groupWorldQuatInv = group.getWorldQuaternion(new THREE.Quaternion()).invert();
    const upperBindQuat = upperBone.quaternion.clone();
    const upperRootRelativeBindQuat = groupWorldQuatInv.clone().multiply(upperBone.getWorldQuaternion(new THREE.Quaternion()));
    const lowerBindQuat = lowerBone.quaternion.clone();
    const lowerRootRelativeBindQuat = groupWorldQuatInv.clone().multiply(lowerBone.getWorldQuaternion(new THREE.Quaternion()));
    // THÊM (khớp cổ chân — xem setLimbAnglePose) — chụp bind-pose của CHÍNH effectorBone (bàn chân cho
    // chân, bàn tay cho tay) cùng kỹ thuật upper/lowerBindQuat ở trên — trước giờ effectorBone chỉ dùng đọc
    // VỊ TRÍ (targetDummy), chưa bao giờ cần bindQuat vì chưa ai set quaternion của nó.
    const effectorBone = skeleton.bones[palmIdx];
    const effectorBindQuat = effectorBone.quaternion.clone();
    const effectorRootRelativeBindQuat = groupWorldQuatInv.clone().multiply(effectorBone.getWorldQuaternion(new THREE.Quaternion()));
    const poleLocalPos = computeDefaultPoleLocalPos(group, lowerBone);
    const poleDummy = new THREE.Object3D();
    poleDummy.position.copy(poleLocalPos);
    group.add(poleDummy);
    poleDummy.updateMatrixWorld(true);
    // SỬA (phản hồi thật user: "cho nút chỉnh tư thế tay chân nhỏ thôi") — thu nhỏ theo tỉ lệ y hệt quả
    // cầu tay/chân ở trên (0.02 -> 0.011).
    const poleGeo = ikPoleHandleGeoRef.current ?? (ikPoleHandleGeoRef.current = new THREE.SphereGeometry(0.011, 10, 10));
    // SỬA (phản hồi thật user, gửi 2 ảnh chụp liên tiếp vẫn thấy "chưa đúng"/"không đúng vị trí" dù toạ độ
    // đo bằng số liệu thật đã khớp 100% với khuỷu tay — lỗi THẬT không phải vị trí mà là MÀU: cyan
    // (0x38bdf8) gần giống hệt tông da/áo mặc định của nhân vật (cũng xanh ngọc/cyan nhạt), đặt đúng NGAY
    // TRÊN bề mặt khuỷu tay (offset = 0) khiến quả cầu gần như LẪN VÀO da nhân vật, mắt thường khó thấy —
    // trước đó (lúc còn đẩy ra xa, lơ lửng giữa nền tối) lại DỄ thấy dù SAI vị trí, nên cứ tưởng "còn chưa
    // đúng" là do toạ độ, không phải màu. Đổi hẳn sang hồng/magenta (khác hẳn mọi tông da nhân vật có sẵn,
    // đồng thời khớp màu nhấn "Motions" của chính tính năng pose-edit này) để luôn nổi bật dù đặt sát khớp.
    const poleMat =
      ikPoleHandleMatRef.current ?? (ikPoleHandleMatRef.current = new THREE.MeshBasicMaterial({ color: 0xec4899, depthTest: false }));
    const poleHandleMesh = new THREE.Mesh(poleGeo, poleMat);
    poleHandleMesh.renderOrder = 11;
    poleHandleMesh.position.copy(poleLocalPos);
    poleHandleMesh.userData.isIKHandle = true;
    poleHandleMesh.userData.characterUrl = group.userData.characterUrl as string;
    poleHandleMesh.userData.ikLimb = limb;
    poleHandleMesh.userData.ikSide = side === "L" ? "left" : "right";
    poleHandleMesh.userData.ikPart = "pole";
    poleHandleMesh.visible = group.userData.characterUrl === poseEditCharacterUrlRef.current;
    group.add(poleHandleMesh);
    // links PHẢI đi từ khớp GẦN effector nhất lùi dần về khớp XA nhất (LowerArm là cha trực tiếp của
    // Palm, UpperArm là cha của LowerArm) — xem solveArmIK, thứ tự này quyết định đúng vòng lặp CCD.
    return {
      effectorBone,
      linkBones: [lowerBone, upperBone],
      targetDummy,
      handleMesh,
      poleDummy,
      poleHandleMesh,
      upperBindQuat,
      upperRootRelativeBindQuat,
      lowerBindQuat,
      lowerRootRelativeBindQuat,
      effectorBindQuat,
      effectorRootRelativeBindQuat,
    };
  }
  // SỬA (xem ghi chú đầy đủ ở buildArmIK — tự viết lại thay cho CCDIKSolver) — chép nguyên công thức CCD
  // (Cyclic Coordinate Descent) từ CCDIKSolver.updateOne() của chính three.js, chỉ đổi cách tra bone/target
  // từ "index trong skeleton.bones" sang "tham chiếu Object3D trực tiếp" — không cần sửa gì khác về mặt
  // toán học, vẫn đúng y hệt hành vi gốc (xoay từng link một chút mỗi vòng lặp để rút ngắn khoảng cách
  // effector-tới-target, lặp `iterations` lần).
  function solveArmIK(arm: ArmIKEntry, iterations = 10) {
    const targetPos = new THREE.Vector3();
    const effectorPos = new THREE.Vector3();
    const linkPos = new THREE.Vector3();
    const invLinkQuat = new THREE.Quaternion();
    const linkScale = new THREE.Vector3();
    const effectorVec = new THREE.Vector3();
    const targetVec = new THREE.Vector3();
    const axis = new THREE.Vector3();
    const q = new THREE.Quaternion();
    arm.targetDummy.updateMatrixWorld(true);
    targetPos.setFromMatrixPosition(arm.targetDummy.matrixWorld);
    for (let iter = 0; iter < iterations; iter++) {
      for (const link of arm.linkBones) {
        link.matrixWorld.decompose(linkPos, invLinkQuat, linkScale);
        invLinkQuat.invert();
        effectorPos.setFromMatrixPosition(arm.effectorBone.matrixWorld);
        effectorVec.subVectors(effectorPos, linkPos).applyQuaternion(invLinkQuat).normalize();
        targetVec.subVectors(targetPos, linkPos).applyQuaternion(invLinkQuat).normalize();
        let angle = targetVec.dot(effectorVec);
        angle = Math.max(-1, Math.min(1, angle));
        angle = Math.acos(angle);
        if (angle < 1e-5) continue;
        axis.crossVectors(effectorVec, targetVec).normalize();
        q.setFromAxisAngle(axis, angle);
        link.quaternion.multiply(q);
        // Xoay link xong phải cập nhật matrixWorld NGAY (cascade xuống mọi bone con, bao gồm effector) để
        // vòng lặp/link TIẾP THEO (hoặc effector đọc ở trên) thấy đúng vị trí MỚI, không phải vị trí cũ.
        link.updateMatrixWorld(true);
      }
    }
    // SỬA (phản hồi thật user: "tạo thêm 1 điểm khuỷu tay được không") — CCD ở trên chỉ lo bàn tay chạm
    // đích, KHÔNG quan tâm khuỷu tay bẻ về hướng nào (có thể ngả bất kỳ hướng nào miễn tay chạm đích, dễ
    // giật bất ngờ giữa các lần kéo) — sau khi CCD hội tụ, XOAY THÊM bắp tay (linkBones[1] = UpperArm)
    // QUANH TRỤC vai→tay hiện tại (không đổi vị trí bàn tay, vì bàn tay đã NẰM ĐÚNG TRÊN trục này — xoay
    // quanh 1 trục luôn giữ nguyên mọi điểm nằm trên chính trục đó) sao cho khuỷu tay rơi đúng vào mặt
    // phẳng chứa vai–poleDummy–tay. Dùng lại ĐÚNG kỹ thuật decompose matrixWorld lấy quaternion world (y
    // hệt vòng lặp CCD ở trên) để tính góc xoay hoàn toàn trong không gian "world hiện tại" của bắp tay,
    // rồi áp qua link.quaternion.multiply — không cần tự quy đổi local/world thủ công.
    const upperArm = arm.linkBones[1];
    const elbowBone = arm.linkBones[0];
    upperArm.matrixWorld.decompose(linkPos, invLinkQuat, linkScale);
    invLinkQuat.invert();
    const elbowWorldPos = elbowBone.getWorldPosition(new THREE.Vector3());
    const palmWorldPos = arm.effectorBone.getWorldPosition(new THREE.Vector3());
    const poleWorldPos = arm.poleDummy.getWorldPosition(new THREE.Vector3());
    const twistAxisWorld = new THREE.Vector3().subVectors(palmWorldPos, linkPos);
    // Tay thẳng hoàn toàn (khuỷu nằm ĐÚNG trên trục vai→tay, trường hợp bind pose/chưa bẻ bao giờ) thì
    // "hướng bẻ khuỷu" vô nghĩa (không xác định được, giống điểm kỳ dị của chuỗi 2 khớp thẳng hàng) — bỏ
    // qua, không áp gì cả, đợi CCD bẻ cong chút ít rồi pole mới có tác dụng.
    if (twistAxisWorld.lengthSq() > 1e-8) {
      twistAxisWorld.normalize();
      const localAxis = twistAxisWorld.clone().applyQuaternion(invLinkQuat);
      const elbowLocal = elbowWorldPos.clone().sub(linkPos).applyQuaternion(invLinkQuat);
      const poleLocal = poleWorldPos.clone().sub(linkPos).applyQuaternion(invLinkQuat);
      const elbowProj = elbowLocal.clone().addScaledVector(localAxis, -elbowLocal.dot(localAxis));
      const poleProj = poleLocal.clone().addScaledVector(localAxis, -poleLocal.dot(localAxis));
      if (elbowProj.lengthSq() > 1e-8 && poleProj.lengthSq() > 1e-8) {
        elbowProj.normalize();
        poleProj.normalize();
        const crossVec = new THREE.Vector3().crossVectors(elbowProj, poleProj);
        const twistAngle = Math.atan2(crossVec.dot(localAxis), elbowProj.dot(poleProj));
        if (Math.abs(twistAngle) > 1e-5) {
          q.setFromAxisAngle(localAxis, twistAngle);
          upperArm.quaternion.multiply(q);
          upperArm.updateMatrixWorld(true);
        }
      }
    }
  }
  // Chụp lại quaternion HIỆN TẠI của 4 khớp tay (2 bên × bắp tay+cẳng tay — ĐÚNG các khớp nằm trong
  // arm.linkBones, Palm KHÔNG có vì solveArmIK chỉ xoay các khớp trong linkBones, không đụng tới effector)
  // từ skeleton của 1 nhân vật — đọc TÊN THẬT của từng bone qua tham chiếu đã resolve sẵn trong characterIKRef
  // (không hardcode tên — xem ghi chú đầy đủ ở buildArmIK, 2 model mặc định của "3D Builder" dùng quy ước
  // Mixamo, khác hẳn man.glb) để applyPoseBones khớp đúng bất kể model đang dùng quy ước đặt tên nào. Dùng
  // CHUNG cho 2 việc: (1) lưu dáng đặt tên (saveCurrentPoseAs), (2) khôi phục dáng tay ĐANG dang dở (chưa
  // lưu tên) ngay sau khi effect "Dựng lại mannequin" tạo skeleton MỚI cho ĐÚNG nhân vật này — nếu không,
  // bất kỳ tương tác nào khác (thêm nhân vật, đổi màu...) kích hoạt effect đó chạy lại sẽ làm dáng tay
  // đang chỉnh bị "giật về" bind pose ngay lập tức, lặp lại ĐÚNG lớp bug đã gặp nhiều lần với pathFacing/
  // preFacingRotationY/pathLocked trước đây trong file này (quên seed lại state qua lần dựng lại).
  // SỬA (phản hồi thật user: "tiếp tục làm khớp chân") — thêm legLeft/legRight vào vòng lặp, giờ chụp CẢ
  // 8 khớp có thể bị IK đổi (UpperArm/LowerArm + UpperLeg/LowerLeg mỗi bên) thay vì chỉ 4 khớp tay — "Lưu
  // dáng" từ nay lưu nguyên dáng toàn thân (tay+chân), không chỉ riêng tay.
  // SỬA (phản hồi thật user: "làm thêm khớp ngón tay") — thêm fingerLeft/fingerRight vào vòng lặp, "Lưu
  // dáng" giờ lưu LUÔN cả độ nắm tay hiện tại (không cần cơ chế riêng — setHandGrip chỉ xoay quaternion
  // của chính các bone này, snapshot theo tên bone generic đã tự động bắt được, không cần sửa gì thêm).
  function snapshotPoseBones(entry: {
    mesh: THREE.SkinnedMesh;
    left: ArmIKEntry;
    right: ArmIKEntry;
    legLeft: ArmIKEntry;
    legRight: ArmIKEntry;
    fingerLeft: FingerSegment[];
    fingerRight: FingerSegment[];
    // SỬA (phản hồi thật user: "làm tiếp khớp hông và khớp cổ") — optional (dấu `?`) vì vẫn còn 1 nơi gọi
    // hàm này (xem oldArmPoseSnapshots) có thể truyền entry CŨ từ trước khi 2 field này tồn tại trong map —
    // thực tế characterIKRef luôn có đủ, nhưng để optional cho an toàn kiểu dữ liệu, không bắt buộc.
    hipJoint?: BodyJointRig | null;
    neckJoint?: BodyJointRig | null;
  }): Record<string, [number, number, number, number]> {
    const snap: Record<string, [number, number, number, number]> = {};
    for (const limb of [entry.left, entry.right, entry.legLeft, entry.legRight]) {
      for (const bone of limb.linkBones) {
        snap[bone.name] = [bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w];
      }
    }
    // THÊM (khớp cổ chân — effectorBone giờ CÓ thể bị xoay bởi setLimbAnglePose, xem ghi chú ở đó) — trước
    // đây effectorBone (bàn tay/bàn chân) chưa bao giờ bị xoay nên không cần lưu, giờ cổ chân ĐÃ xoay thì
    // phải lưu để "Lưu dáng hiện tại"/applyPoseData khôi phục đúng, không mất góc cổ chân khi tải lại.
    for (const limb of [entry.left, entry.right, entry.legLeft, entry.legRight]) {
      const bone = limb.effectorBone;
      snap[bone.name] = [bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w];
    }
    for (const seg of [...entry.fingerLeft, ...entry.fingerRight]) {
      snap[seg.bone.name] = [seg.bone.quaternion.x, seg.bone.quaternion.y, seg.bone.quaternion.z, seg.bone.quaternion.w];
    }
    for (const joint of [entry.hipJoint, entry.neckJoint]) {
      if (!joint) continue;
      snap[joint.bone.name] = [joint.bone.quaternion.x, joint.bone.quaternion.y, joint.bone.quaternion.z, joint.bone.quaternion.w];
    }
    return snap;
  }
  function applyPoseBones(mesh: THREE.SkinnedMesh, snap: Record<string, [number, number, number, number]>) {
    for (const [name, q] of Object.entries(snap)) {
      const bone = mesh.skeleton.bones.find((b) => b.name === name);
      bone?.quaternion.set(q[0], q[1], q[2], q[3]);
    }
  }
  // SỬA (phản hồi thật user: "tiếp tục làm khớp chân") — tra ĐÚNG 1 trong 4 chuỗi IK (2 tay + 2 chân) của
  // 1 nhân vật theo limb+side — dùng chung ở mọi chỗ cần "tìm đúng chuỗi đang nói tới" thay vì lặp lại
  // `limb === "leg" ? ... : ...` rải rác, xem updateIKHandleVisibility/pickIKHandleAt/beginIKHandDrag/
  // applyIKHandDrag.
  function getLimbEntry(
    entry: { left: ArmIKEntry; right: ArmIKEntry; legLeft: ArmIKEntry; legRight: ArmIKEntry },
    limb: "arm" | "leg",
    side: "left" | "right"
  ): ArmIKEntry {
    if (limb === "leg") return side === "left" ? entry.legLeft : entry.legRight;
    return side === "left" ? entry.left : entry.right;
  }
  // Ẩn/hiện ĐÚNG 4 quả cầu tay cầm của ĐÚNG nhân vật đang ở chế độ "chỉnh dáng" (poseEditCharacterUrlRef)
  // — gọi lại mỗi khi bật/tắt chế độ này, VÀ mỗi lần effect "Dựng lại mannequin" tạo quả cầu mới (seed lại
  // đúng trạng thái hiện/ẩn, không chờ người dùng bấm lại).
  function updateIKHandleVisibility() {
    const activeUrl = poseEditCharacterUrlRef.current;
    for (const entry of characterIKRef.current.values()) {
      for (const limb of [entry.left, entry.right, entry.legLeft, entry.legRight]) {
        limb.handleMesh.visible = limb.handleMesh.userData.characterUrl === activeUrl;
        limb.poleHandleMesh.visible = limb.poleHandleMesh.userData.characterUrl === activeUrl;
      }
    }
  }
  // Raycast riêng cho quả cầu tay cầm IK — KHÔNG lẫn vào pickMannequinAt (Box3 bounding-box kiểu khác hẳn)
  // hay path raycast khác, dùng danh sách phẳng ikHandleMeshesRef (dựng lại mỗi lần rebuild mannequin) +
  // chỉ xét quả cầu ĐANG hiện (ẩn = không bấm trúng được, đúng ý "chỉ bấm được khi đang pose-edit"). "part"
  // phân biệt quả cầu KHỚP CUỐI (bàn tay/bàn chân — kéo = đổi vị trí, chạy CCD) với quả cầu pole (khuỷu
  // tay/đầu gối — kéo = chỉ đổi hướng bẻ, không đổi vị trí khớp cuối) — xem beginIKHandDrag/applyIKHandDrag.
  // "limb" phân biệt tay/chân — xem getLimbEntry.
  function pickIKHandleAt(
    clientX: number,
    clientY: number
  ): { characterUrl: string; limb: "arm" | "leg"; side: "left" | "right"; part: "hand" | "pole" } | null {
    const mount = mountRef.current;
    const camera = cameraRef.current;
    if (!mount || !camera) return null;
    const visibleHandles = ikHandleMeshesRef.current.filter((m) => m.visible);
    if (visibleHandles.length === 0) return null;
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(mouse, camera);
    const hits = raycasterRef.current.intersectObjects(visibleHandles, false);
    if (hits.length === 0) return null;
    const hit = hits[0].object;
    return {
      characterUrl: hit.userData.characterUrl as string,
      limb: (hit.userData.ikLimb as "arm" | "leg" | undefined) ?? "arm",
      side: hit.userData.ikSide as "left" | "right",
      part: (hit.userData.ikPart as "hand" | "pole" | undefined) ?? "hand",
    };
  }
  function beginIKHandDrag(characterUrl: string, limb: "arm" | "leg", side: "left" | "right", part: "hand" | "pole") {
    const entry = characterIKRef.current.get(characterUrl);
    const arm = entry ? getLimbEntry(entry, limb, side) : undefined;
    const camera = cameraRef.current;
    if (!arm || !camera) return;
    ikDraggingRef.current = { characterUrl, limb, side, part };
    const dummy = part === "pole" ? arm.poleDummy : arm.targetDummy;
    // Chốt mặt phẳng NGAY lúc bắt đầu kéo — quay mặt về camera (pháp tuyến = hướng camera đang nhìn), đi
    // qua ĐÚNG vị trí world hiện tại của quả cầu, giữ NGUYÊN trong suốt lượt kéo (không tính lại mỗi khung
    // hình) để quả cầu không bị "trôi" ra xa/gần camera khi khách rê chuột.
    dummy.updateMatrixWorld(true);
    const worldPos = dummy.getWorldPosition(new THREE.Vector3());
    const camDir = new THREE.Vector3();
    camera.getWorldDirection(camDir);
    ikDragPlaneRef.current.setFromNormalAndCoplanarPoint(camDir, worldPos);
  }
  function endIKHandDrag() {
    ikDraggingRef.current = null;
  }
  // Gọi mỗi lần chuột di chuyển trong lúc đang kéo quả cầu tay cầm IK (xem handlePointerMove) — raycast
  // điểm chuột hiện tại lên mặt phẳng đã chốt lúc beginIKHandDrag, dùng kết quả làm vị trí MỚI của ĐÚNG
  // dummy đang kéo (targetDummy = bàn tay, poleDummy = khuỷu tay — xem drag.part), giải lại IK ngay (CCD +
  // xoắn pole hội tụ chỉ sau vài vòng lặp, đủ rẻ để gọi mỗi lần đổi).
  function applyIKHandDrag(clientX: number, clientY: number) {
    const drag = ikDraggingRef.current;
    const mount = mountRef.current;
    const camera = cameraRef.current;
    if (!drag || !mount || !camera) return;
    const entry = characterIKRef.current.get(drag.characterUrl);
    const arm = entry ? getLimbEntry(entry, drag.limb, drag.side) : undefined;
    const dummy = arm ? (drag.part === "pole" ? arm.poleDummy : arm.targetDummy) : undefined;
    if (!arm || !dummy || !dummy.parent) return;
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(mouse, camera);
    const hitPoint = new THREE.Vector3();
    if (!raycasterRef.current.ray.intersectPlane(ikDragPlaneRef.current, hitPoint)) return;
    const localPos = dummy.parent.worldToLocal(hitPoint.clone());
    dummy.position.copy(localPos);
    dummy.updateMatrixWorld(true);
    solveArmIK(arm);
    // SỬA (phản hồi thật user: "điểm chỉnh khuỷu tay hiện tại không gắn với khuỷu tay" — poleDummy là 1
    // điểm TĨNH, không tự bám theo khuỷu tay khi tay di chuyển, nên mỗi lần kéo BÀN TAY xong, khuỷu tay đã
    // bẻ sang vị trí khác hẳn mà quả cầu khuỷu vẫn đứng yên chỗ cũ — trông như 2 thứ không liên quan gì
    // nhau) — ĐANG kéo BÀN TAY (không phải đang kéo chính quả cầu khuỷu) thì tự dịch lại poleDummy về sát
    // khuỷu tay HIỆN TẠI (zero-twist, xem computeDefaultPoleLocalPos) sau mỗi lần giải IK, để quả cầu khuỷu
    // luôn trông như "gắn liền" khuỷu tay suốt lúc kéo tay — khách vẫn kéo riêng được quả cầu khuỷu/gối
    // bất kỳ lúc nào muốn CHỦ ĐỘNG đổi hướng bẻ khác với mặc định (xem rebuild effect — pole đã đưa lại
    // vào ikHandleMeshesRef sau khi thử khoá cứng không kéo được bị user báo "không chỉnh được").
    if (drag.part === "hand") {
      const group = arm.targetDummy.parent as THREE.Group;
      const poleLocalPos = computeDefaultPoleLocalPos(group, arm.linkBones[0]);
      arm.poleDummy.position.copy(poleLocalPos);
      arm.poleDummy.updateMatrixWorld(true);
    }
    // 2 quả cầu nhìn thấy được phải tự bám theo ĐÚNG vị trí dummy tương ứng (4 object riêng biệt, không
    // phải cùng 1 object — xem buildArmIK) — đồng bộ CẢ 2 cho đơn giản, dù chỉ 1 trong 2 dummy vừa đổi vị
    // trí (dummy còn lại đồng bộ "thừa" nhưng vô hại, vị trí nó không đổi).
    arm.handleMesh.position.copy(arm.targetDummy.position);
    arm.poleHandleMesh.position.copy(arm.poleDummy.position);
  }
  // Bật chế độ "chỉnh dáng tay" cho ĐÚNG 1 nhân vật — dừng hẳn clip animation đang phát trước (nếu không,
  // mixer.update() mỗi khung hình trong loop() sẽ ghi đè mất góc xoay khớp tay vừa chỉnh tay, xem ghi chú
  // đầy đủ ở motionMixersRef/setCharacterMotion).
  function enterHandPoseMode(characterUrl: string) {
    setCharacterMotion(characterUrl, null);
    // SỬA (xem ghi chú đầy đủ ở khai báo frozenPoseUrlsRef) — đánh dấu NGAY từ đây (không đợi tới lúc
    // thoát) để loop() bỏ qua mixer.update() CẢ TRONG LẪN SAU PHIÊN chỉnh dáng, tới khi có 1 Motion thật sự
    // mới được gán (xem setCharacterMotion) — ngăn fadeOut(0.2) dở dang ở trên "nổ ra" lúc thoát.
    frozenPoseUrlsRef.current.add(characterUrl);
    // SỬA (phản hồi thật user: "khi cho nhân vật ngồi các điểm chỉnh cử động không đúng vị trí" — xem ghi
    // chú đầy đủ ở syncIKHandlesToCurrentPose) — nhân vật vừa dừng Motion (vd "Ngồi") ở trên, khung xương
    // đang đứng ĐÚNG dáng ngồi nhưng quả cầu tay cầm IK vẫn ở vị trí bind-pose cũ — đồng bộ lại NGAY để
    // quả cầu bám đúng tay/chân thật, không cần đợi 1 lần "Dựng lại mannequin" nào khác mới đúng chỗ.
    syncIKHandlesToCurrentPose(characterUrl);
    poseEditCharacterUrlRef.current = characterUrl;
    // SỬA (phản hồi thật user: "tay kéo di chuyển không lên hiện ra vì sẽ gây khó thao tác" — tay cầm
    // dịch chuyển/vòng xoay/khối scale của nhân vật ĐÈ LÊN đúng chỗ quả cầu tay cầm IK (đều ở quanh thân
    // trên nhân vật), rất dễ kéo lộn sang tay cầm SAI — xem lại đúng gizmoSuppressedRef đã có sẵn (dùng
    // để ẩn gizmo lúc đang phát 1 động tác, xem syncGizmoVisibility/setCharacterMotion), tái dùng NGUYÊN
    // cơ chế đó để ẩn hẳn 3 bộ tay cầm thường trong lúc đang chỉnh dáng tay.
    gizmoSuppressedRef.current = true;
    updateIKHandleVisibility();
    onPoseEditChange?.(true);
    // SỬA (phản hồi thật user: nút nổi "Motions" góc trên-trái khung 3D — đọc poseEditCharacterUrlRef
    // TRỰC TIẾP lúc render để biết sáng/mờ, cùng pattern forceRerender đã dùng cho mọi nút nổi khác trong
    // file này — phải ép re-render ngay ở đây, nếu không nút nổi vẫn hiện SAI trạng thái tới khi có 1 sự
    // kiện khác (vd mannequin rebuild) tình cờ render lại.
    forceRerender((n) => n + 1);
  }
  function exitHandPoseMode() {
    endIKHandDrag();
    poseEditCharacterUrlRef.current = null;
    gizmoSuppressedRef.current = false;
    updateIKHandleVisibility();
    onPoseEditChange?.(false);
    // SỬA (phản hồi thật user: "sau khi chọn cử động của 2 nhân vật và lưu thì chỏ chuột vào nhân vật
    // không bắt chuột được" — "Chọn nhiều" (multiSelectModeRef) chỉ tắt được bằng nút nằm NGAY TRONG panel
    // IK, mà panel đó biến mất khi thoát "Motions" (bấm nút nổi hoặc chọn nhân vật khác) — multiSelectModeRef
    // vẫn còn BẬT âm thầm, khiến handlePointerDown tiếp tục chặn mọi cú bấm vào nhân vật để toggle nhóm thay
    // vì chọn nhân vật bình thường, mà không còn UI nào để thấy/tắt lại — giờ thoát hẳn chế độ chọn dáng tay
    // thì TẮT LUÔN "Chọn nhiều", trả lại click chuột bình thường ngay.
    multiSelectModeRef.current = false;
    setMultiSelectActive(false);
    multiSelectedUrlsRef.current = [];
    setMultiSelectedUrls([]);
  }
  function saveCurrentPoseAs(characterUrl: string, name: string) {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return;
    const modelUrl = characters.find((c) => c.url === characterUrl)?.modelUrl ?? "/models/man.glb";
    customPosesRef.current.set(name, { modelUrl, bones: snapshotPoseBones(entry) });
    onCustomPoseListChange?.(Array.from(customPosesRef.current.keys()));
  }
  function deleteCustomPose(name: string) {
    customPosesRef.current.delete(name);
    onCustomPoseListChange?.(Array.from(customPosesRef.current.keys()));
  }
  function applyCustomPose(characterUrl: string, name: string) {
    const saved = customPosesRef.current.get(name);
    const entry = characterIKRef.current.get(characterUrl);
    if (!saved || !entry) return;
    setCharacterMotion(characterUrl, null);
    // SỬA (xem ghi chú đầy đủ ở khai báo frozenPoseUrlsRef) — dáng tuỳ chỉnh áp vào đây cũng set bone
    // THẲNG như enterHandPoseMode, cần đóng băng mixer y hệt, không thì loop() update() lại kéo về bind
    // pose ngay khung hình kế tiếp.
    frozenPoseUrlsRef.current.add(characterUrl);
    applyPoseBones(entry.mesh, saved.bones);
  }
  function getPoseSnapshot(characterUrl: string): Record<string, [number, number, number, number]> | null {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return null;
    return snapshotPoseBones(entry);
  }
  function applyPoseData(characterUrl: string, poseData: Record<string, [number, number, number, number]>) {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return;
    setCharacterMotion(characterUrl, null);
    frozenPoseUrlsRef.current.add(characterUrl);
    applyPoseBones(entry.mesh, poseData);
  }
  // SỬA (phản hồi thật user: "tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — bấm 1 dáng trong
  // "Thư viện dáng" lúc CHƯA có nhân vật nào trong cảnh thì cha (ThreeDBuilderClient) sẽ tự thêm 1 nhân vật
  // mới rồi gọi hàm này áp dáng lên NGAY — nhưng model .glb của nhân vật vừa thêm tải BẤT ĐỒNG BỘ (rebuild
  // effect ở trên), characterIKRef chưa chắc có entry kịp lúc gọi applyPoseData thường (vốn bỏ qua im lặng
  // nếu !entry) — hàm này THAY VÌ BỎ QUA sẽ tự chờ, kiểm tra lại mỗi khung hình tới khi entry sẵn sàng (hoặc
  // quá hạn 5s thì thôi, tránh treo vô hạn nếu model lỗi không tải được).
  function applyPoseDataWhenReady(characterUrl: string, poseData: Record<string, [number, number, number, number]>) {
    const deadline = performance.now() + 5000;
    const tryApply = () => {
      const entry = characterIKRef.current.get(characterUrl);
      if (entry) {
        setCharacterMotion(characterUrl, null);
        frozenPoseUrlsRef.current.add(characterUrl);
        applyPoseBones(entry.mesh, poseData);
        return;
      }
      if (performance.now() < deadline) requestAnimationFrame(tryApply);
    };
    tryApply();
  }
  // THÊM (tính năng "tạo dáng từ ảnh" — user upload 1 ảnh người đang tạo dáng, AI ước lượng góc khớp,
  // áp lên nhân vật) — áp 1 góc (độ, đã quy đổi radian ở applyEstimatedPose) lên ĐÚNG 1 cánh tay/chân,
  // dùng CHUNG công thức trục cục bộ đã verify cho khớp hông/cổ (xem setBodyJointPose): xoay THẲNG xương
  // trên (vai/háng) theo raise+outward, xoay xương dưới (khuỷu/gối) theo 1 góc bản lề duy nhất — KHÔNG
  // qua CCDIKSolver/targetDummy (ảnh không cho toạ độ 3D bàn tay/bàn chân thật, chỉ cho góc khớp gần
  // đúng) — set TUYỆT ĐỐI (không cộng dồn), giống hệt setBodyJointPose.
  // Trục RAISE_AXIS/OUTWARD_AXIS/BEND_AXIS đã VERIFY bằng test trực quan thật (gọi trực tiếp hàm này
  // qua 1 hook debug tạm, cô lập từng góc một, xem nhân vật xoay đúng hướng không — cùng phương pháp đã
  // dùng cho BEND_AXIS/LEAN_AXIS/TWIST_AXIS của setBodyJointPose). 2 phát hiện quan trọng khác giả định
  // ban đầu:
  // 1) RAISE_AXIS của TAY và CHÂN KHÁC NHAU — tay bind-pose chĩa NGANG (dọc theo trục X của root-relative
  //    space do offset xương vai), trong khi chân bind-pose chĩa THẲNG XUỐNG (dọc Y, giống trục spine) —
  //    nên trục "nâng" cho tay phải là (0,0,1) (mới nâng được lên cao), còn chân vẫn dùng (1,0,0) (giống
  //    BEND_AXIS của setBodyJointPose, cùng lý do: bind-pose chân VÀ spine đều dọc theo Y).
  // 2) Thang đo "raise" của TAY trong EstimatedPose (0..180, "180 = thẳng lên trời") KHÔNG phải độ xoay
  //    thật — xoay thật từ ngang(0°) lên thẳng đứng(90°) chỉ cần 90°, nên input 180 phải CHIA 2 trước khi
  //    đổi radian (xem applyEstimatedPose) — lỗi này KHÔNG áp dụng cho chân vì thang đo chân (0..120) đã
  //    là góc xoay thật ngay từ đầu.
  // THÊM (tính năng "click điểm khớp trên ảnh 2D + độ sâu" — cách A, thay thế AI đoán góc tay bằng click
  // thủ công + độ sâu thật) — cần ĐỘ DÀI XƯƠNG THẬT (cánh tay trên/cẳng tay) của ĐÚNG nhân vật đang chọn
  // để hiệu chỉnh tỉ lệ "độ sâu ảnh" (đơn vị xám 0-255, không có đơn vị thật) sang đơn vị cảnh 3D — theo
  // đúng chủ trương "tính toán, không đoán hằng số" (xem feedback_calculate_dont_guess) — route phía
  // server GIẢI HỆ PHƯƠNG TRÌNH dùng 2 số này làm ràng buộc, không tự bịa 1 hệ số zoom cố định.
  // Độ dài xương KHÔNG đổi theo dáng hiện tại (xương cứng, chỉ xoay không giãn) nên đọc world position
  // SỐNG của linkBones/effectorBone bất kỳ lúc nào cũng ra đúng kết quả, không cần đợi về bind-pose.
  // THÊM (gắn phụ kiện 3D vào xương nhân vật — vd túi xách đeo chéo, phản hồi thật user: "có cách nào
  // gắn cho nhân vật đeo túi được không" + xác nhận "phải xoay theo nhân vật") — danh sách tên xương THẬT
  // theo thứ tự ƯU TIÊN cho mỗi vị trí gắn, cùng quy ước đã dùng cho HIPS_BONE_NAMES (rig khác nhau đặt
  // tên khác nhau — "Hips" kiểu model riêng vs "mixamorigHips"/"mixamorig:Hips" kiểu Mixamo) — thử LẦN
  // LƯỢT, dùng cái đầu tiên tìm thấy. "chest" ưu tiên Spine2 (gần vai/ngực nhất, hợp lý nhất cho dây đeo
  // chéo) nhưng rơi dần về Spine1/Spine nếu model không có đủ chuỗi xương sống chi tiết.
  const PROP_BONE_CANDIDATES: Record<string, string[]> = {
    hips: ["Hips", "mixamorigHips", "mixamorig:Hips"],
    chest: [
      "Spine2",
      "mixamorigSpine2",
      "mixamorig:Spine2",
      "Spine1",
      "mixamorigSpine1",
      "mixamorig:Spine1",
      "Spine",
      "mixamorigSpine",
      "mixamorig:Spine",
    ],
    leftShoulder: ["LeftShoulder", "mixamorigLeftShoulder", "mixamorig:LeftShoulder", "LeftArm", "mixamorigLeftArm", "mixamorig:LeftArm"],
    rightShoulder: [
      "RightShoulder",
      "mixamorigRightShoulder",
      "mixamorig:RightShoulder",
      "RightArm",
      "mixamorigRightArm",
      "mixamorig:RightArm",
    ],
  };
  // SỬA (bug thật đo được 2026-12-24) — ĐỔI từ sc.children.find (chỉ tìm con TRỰC TIẾP của scene) sang
  // sc.traverse (tìm xuyên suốt mọi cấp lồng nhau) — vì sau khi gắn vào xương (bone.add), propGroup không
  // còn là con trực tiếp của scene nữa, sc.children.find sẽ KHÔNG BAO GIỜ tìm lại được nó, khiến mọi lần
  // gọi lại (đổi offset, gỡ phụ kiện, dựng lại mannequin) sau lần gắn đầu tiên đều âm thầm thất bại.
  function findPropGroup(propUrl: string): THREE.Group | null {
    const sc = sceneRef.current;
    if (!sc) return null;
    let found: THREE.Group | null = null;
    sc.traverse((obj) => {
      if (found) return;
      if (obj.userData.isCharacterMannequin === true && obj.userData.characterUrl === propUrl && obj.userData.isCameraObject !== true) {
        found = obj as THREE.Group;
      }
    });
    return found;
  }
  // Áp LẠI mọi phụ kiện đang gắn (propAttachmentsRef) — gọi mỗi khi effect "Dựng lại mannequin" dựng xong
  // (xem lời gọi ở đó) VÀ ngay sau khi user vừa gắn/chỉnh offset (để thấy hiệu ứng tức thì, không cần đợi
  // 1 lần dựng lại mannequin nào khác mới cập nhật).
  function reapplyPropAttachments() {
    const sc = sceneRef.current;
    for (const [propUrl, att] of propAttachmentsRef.current) {
      const propGroup = findPropGroup(propUrl);
      const charEntry = characterIKRef.current.get(att.characterUrl);
      if (!propGroup || !charEntry) continue;
      const bone = charEntry.mesh.skeleton.bones.find((b) => b.name === att.boneName);
      if (!bone) continue;
      bone.add(propGroup);
      // SỬA (bug thật đo được 2026-12-24, qua console.log trực tiếp giá trị set vào propGroup.position) —
      // bone.add() chỉ đổi cha, KHÔNG bù scale thế giới. Xương rig Mixamo mang theo scale rất nhỏ kế thừa
      // từ bind pose (đo thật ~0.0055, không phải 1) — nên KHÔNG CHỈ scale của đồ vật bị thu nhỏ theo, mà
      // CẢ offsetPosition (độ lệch vị trí) cũng bị "nuốt" theo cùng tỉ lệ đó khi set trực tiếp vào không
      // gian cục bộ của xương: kéo thanh trượt Lệch X từ 0.15 lên 0.45 (chênh 0.3 mét) chỉ tạo ra chênh
      // lệch THẾ GIỚI ~0.3 × 0.0055 ≈ 0.0017m — gần như không thấy được bằng mắt, y hệt triệu chứng user
      // báo "đã gắn vào chỉnh không được". Bù lại CẢ vị trí lẫn scale theo đúng 1 phép tính: chia cho scale
      // THẬT của xương tại thời điểm này (đo qua matrixWorld, không giả định/hard-code) để offsetPosition
      // (vd 0.15) đúng nghĩa là MÉT THẾ GIỚI thật như thanh trượt thể hiện (-0.5..0.5), không phụ thuộc vào
      // xương cụ thể đang gắn có scale bind-pose bao nhiêu.
      sc?.updateMatrixWorld(true);
      const boneWorldScale = new THREE.Vector3();
      bone.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), boneWorldScale);
      propGroup.position.set(
        att.offsetPosition[0] / (boneWorldScale.x || 1),
        att.offsetPosition[1] / (boneWorldScale.y || 1),
        att.offsetPosition[2] / (boneWorldScale.z || 1)
      );
      propGroup.rotation.set(
        (att.offsetRotationDeg[0] * Math.PI) / 180,
        (att.offsetRotationDeg[1] * Math.PI) / 180,
        (att.offsetRotationDeg[2] * Math.PI) / 180
      );
      propGroup.scale.set(
        att.desiredWorldScale[0] / (boneWorldScale.x || 1),
        att.desiredWorldScale[1] / (boneWorldScale.y || 1),
        att.desiredWorldScale[2] / (boneWorldScale.z || 1)
      );
    }
  }
  // boneLabel: 1 trong các khoá của PROP_BONE_CANDIDATES ("hips"/"chest"/"leftShoulder"/"rightShoulder") —
  // trả về false nếu không tìm thấy nhân vật/đồ vật/xương phù hợp nào (UI tự báo lỗi, không throw).
  function attachPropToCharacter(
    propUrl: string,
    characterUrl: string,
    boneLabel: string,
    offsetPosition: [number, number, number],
    offsetRotationDeg: [number, number, number]
  ): boolean {
    const charEntry = characterIKRef.current.get(characterUrl);
    const candidates = PROP_BONE_CANDIDATES[boneLabel];
    if (!charEntry || !candidates) return false;
    const bone = charEntry.mesh.skeleton.bones.find((b) => candidates.includes(b.name));
    if (!bone) return false;
    // SỬA (bug thật đo được 2026-12-24) — chụp lại scale THẬT SỰ (thế giới) của đồ vật NGAY TRƯỚC khi gắn/
    // gắn lại (dùng matrixWorld, không đọc .scale thô) — hoạt động đúng trong cả 2 trường hợp: lần đầu gắn
    // (còn là con trực tiếp của scene, scale cục bộ = scale thế giới) VÀ gắn lại/đổi offset khi đã đang gắn
    // (đã lồng trong xương từ trước, scale thế giới lúc này đã là giá trị ĐÚNG do lần áp trước bù rồi) —
    // cả 2 trường hợp đều cho ra đúng scale mong muốn, không cần phân biệt case.
    const propGroup = findPropGroup(propUrl);
    let desiredWorldScale: [number, number, number] = [1, 1, 1];
    if (propGroup) {
      sceneRef.current?.updateMatrixWorld(true);
      const ws = new THREE.Vector3();
      propGroup.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), ws);
      desiredWorldScale = [ws.x, ws.y, ws.z];
    }
    propAttachmentsRef.current.set(propUrl, { characterUrl, boneName: bone.name, offsetPosition, offsetRotationDeg, desiredWorldScale });
    reapplyPropAttachments();
    return true;
  }
  // THÊM (tính năng tự động gắn túi theo ảnh 2D) — nhân vật/đồ vật vừa thêm vào state `characters` chưa
  // chắc đã có Group Three.js thật trong scene ngay (effect "Dựng lại mannequin" chạy ở tick sau), nên gọi
  // attachPropToCharacter ngay lúc này sẽ thất bại. Copy ĐÚNG khung poll của applyEstimatedPoseWhenReady
  // (deadline 5000ms, requestAnimationFrame) — chỉ khác điều kiện sẵn sàng là CẢ propGroup lẫn charEntry.
  function attachPropToCharacterWhenReady(
    propUrl: string,
    characterUrl: string,
    boneLabel: string,
    offsetPosition: [number, number, number],
    offsetRotationDeg: [number, number, number]
  ): void {
    const deadline = performance.now() + 5000;
    const tryAttach = () => {
      if (findPropGroup(propUrl) && characterIKRef.current.get(characterUrl)) {
        attachPropToCharacter(propUrl, characterUrl, boneLabel, offsetPosition, offsetRotationDeg);
        return;
      }
      if (performance.now() < deadline) requestAnimationFrame(tryAttach);
    };
    tryAttach();
  }
  // Gỡ phụ kiện khỏi nhân vật — trả lại làm đồ vật tự do (con trực tiếp của scene), GIỮ NGUYÊN vị trí/góc
  // xoay THẾ GIỚI hiện tại (không "giật" về đâu khác) bằng attach() (Three.js tự tính lại local transform
  // tương đương để world transform không đổi), rồi đồng bộ lại y hệt vào state ch.x/y/rotation* để lần
  // dựng lại mannequin tiếp theo (effect ở trên) không đặt nó về vị trí preset cũ.
  function detachPropFromCharacter(propUrl: string): { worldPosition: [number, number, number]; worldRotationY: number } | null {
    const sc = sceneRef.current;
    const propGroup = findPropGroup(propUrl);
    if (!sc || !propGroup) return null;
    propAttachmentsRef.current.delete(propUrl);
    sc.updateMatrixWorld(true);
    sc.attach(propGroup);
    return {
      worldPosition: [propGroup.position.x, propGroup.position.y, propGroup.position.z],
      worldRotationY: propGroup.rotation.y,
    };
  }
  function getPropAttachment(propUrl: string): { characterUrl: string; boneName: string } | null {
    const att = propAttachmentsRef.current.get(propUrl);
    return att ? { characterUrl: att.characterUrl, boneName: att.boneName } : null;
  }
  function getArmBoneLengths(
    characterUrl: string
  ): { left: { upper: number; lower: number }; right: { upper: number; lower: number } } | null {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return null;
    const measure = (side: "left" | "right") => {
      const rig = getLimbEntry(entry, "arm", side);
      const shoulderPos = new THREE.Vector3();
      const elbowPos = new THREE.Vector3();
      const wristPos = new THREE.Vector3();
      rig.linkBones[1].getWorldPosition(shoulderPos); // UpperArm bone — gốc xương = khớp vai
      rig.linkBones[0].getWorldPosition(elbowPos); // LowerArm bone — gốc xương = khớp khuỷu
      rig.effectorBone.getWorldPosition(wristPos); // Palm bone — gốc xương = khớp cổ tay
      return { upper: shoulderPos.distanceTo(elbowPos), lower: elbowPos.distanceTo(wristPos) };
    };
    return { left: measure("left"), right: measure("right") };
  }
  function setLimbAnglePose(
    characterUrl: string,
    limb: "arm" | "leg",
    side: "left" | "right",
    pose: {
      raise: number;
      outward: number;
      bend: number;
      twist?: number;
      // THÊM (phản hồi thật user: "khi mà có quá bao nhiêu độ thì tay dựng sai" — xem ghi chú đầy đủ ở
      // dưới, chỗ dùng 4 trường này) — góc THÔ (radian, không clamp/mã hoá) để dựng bằng 1 PHÉP XOAY DUY
      // NHẤT thay vì 2 phép xoay tuần tự kiểu Euler-angle — optional vì chỉ luồng toạ độ 3D thật mới có.
      upperAngleFromRest?: number;
      upperAzimuth?: number;
      lowerAngleFromRest?: number;
      lowerAzimuth?: number;
      forwardSubject?: THREE.Vector3;
      // THÊM (khớp cổ chân — phản hồi thật user: "nhân vật mình châu có khớp cỏ chân đúng không", xác nhận
      // chưa làm, user đồng ý làm thêm) — CHỈ áp dụng khi limb==="leg" (bàn chân), tay không đụng tới.
      footBend?: number;
      footTwist?: number;
    }
  ) {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return;
    const rig = getLimbEntry(entry, limb, side);
    const sideSign = side === "left" ? 1 : -1;
    // raise: nâng chi lên cao — trục KHÁC NHAU giữa tay/chân (xem ghi chú đầy đủ ở trên hàm). Riêng tay
    // còn cần NHÂN sideSign — đo thật bằng debugGetHandPositions xác nhận: KHÔNG nhân sideSign thì tay
    // phải bị hạ THẤP xuống (Y giảm) khi raise dương, ngược hẳn tay trái (Y tăng) — 2 tay là ảnh bind-pose
    // đối xứng gương nên cùng 1 trục thế giới tạo hiệu ứng NGƯỢC DẤU giữa 2 bên, phải tự bù lại giống
    // outward. Chân thì KHÔNG cần nhân sideSign (bind-pose chân đối xứng khác kiểu, trục (1,0,0) đã đúng
    // dấu sẵn cho cả 2 bên — xem test legLeft.raise=90 nâng đùi đúng hướng không cần sideSign).
    // SỬA (lỗi thật phát hiện qua D:\quỳ.json — dáng quỳ 1 gối: legLeft (raise nhỏ, gần bind-pose) khớp
    // tốt (dot~0.99) nhưng legRight (raise=86°, đùi gập gần ngang) khớp CỰC TỆ (dot~0.05, lệch gần 180°) —
    // nguyên nhân: ghi chú cũ "chân KHÔNG cần nhân sideSign" chỉ test legLeft, mà sideSign=+1 cho bên trái
    // vốn là PHÉP NHÂN VÔ HIỆU (1×(1,0,0)=(1,0,0)) — không bao giờ phân biệt được "có/không nhân sideSign"
    // khi chỉ test 1 bên trái, lỗi thật chỉ lộ ra ở bên PHẢI (sideSign=-1) — verify số qua sweep thật (xem
    // check-rightupleg.mjs): RAISE_AXIS=(-1,0,0) cho chân phải khớp dot=0.90, (1,0,0) cũ chỉ dot=0.05 →
    // XÁC NHẬN chân CŨNG cần nhân sideSign giống tay, không phải ngoại lệ như ghi chú cũ tưởng.
    const RAISE_AXIS = limb === "arm" ? new THREE.Vector3(0, 0, sideSign) : new THREE.Vector3(sideSign, 0, 0);
    // outward: xoay thêm ra trước/sau thân quanh trục lên-xuống — dấu đảo theo bên để "ra ngoài" luôn
    // cùng 1 ý nghĩa vật lý ở cả 2 tay/chân (giống cách sideSign áp cho setHandGrip).
    const OUTWARD_AXIS = new THREE.Vector3(0, sideSign, 0);
    // bend (khuỷu/gối): bản lề đơn giản quanh 1 trục ngang cục bộ của xương dưới.
    // SỬA (phản hồi thật user: "từ khuỷu tay đến bàn tay không điều khiển co vào được" — đo bằng
    // debugGetLowerBoneWorldPos xác nhận: elbowBend=150 KHÔNG làm bàn tay nhúc nhích dù chỉ 1mm, trong khi
    // kneeBend=90 di chuyển bàn chân rõ rệt) — nguyên nhân: bind-pose xương CẲNG TAY chĩa dọc trục X (giống
    // hướng RAISE_AXIS của tay phải bù sideSign), còn bind-pose xương CẲNG CHÂN chĩa dọc trục Y — BEND_AXIS
    // =(1,0,0) do đó TRÙNG với chính trục dài của cẳng tay (chỉ tạo ra xoay vặn tại chỗ, không bẻ gập được)
    // nhưng lại VUÔNG GÓC với trục dài của cẳng chân (tạo bản lề đúng nghĩa) — cùng gốc lỗi đã gặp với
    // RAISE_AXIS (tay/chân bind-pose khác hướng, cần trục khác nhau) nhưng lúc đó quên áp dụng luôn cho
    // BEND_AXIS. Tay dùng lại ĐÚNG trục (0,0,sideSign) đã verify cho RAISE_AXIS (cùng lý do hình học: cẳng
    // tay lúc raise=0/outward=0 nối thẳng hàng trục dài với cánh tay trên, cần trục vuông góc X giống hệt).
    // SỬA (lỗi thật user phát hiện qua ảnh thật: "ống chân trái từ đầu gối xuống bàn chân đang quay sang
    // bên phải" — dù đã sửa 1 lượt (BEND_AXIS=(sideSign,0,0)/TWIST_AXIS=(0,1,0), dot~0.85-0.86) — quét kỹ
    // lại mới phát hiện: TRẦN tối đa đạt được với CHÍNH cặp trục đó chỉ ~0.85-0.87 (không phải do chọn sai
    // GIÁ TRỊ, mà do chọn sai TRỤC) — quét toàn bộ cặp trục X/Y/Z cho chân, tìm ra BEND_AXIS=(0,1,0)
    // (KHÔNG còn nhân sideSign) cho trần tối đa ~0.996-0.999 (gần tuyệt đối) — xem
    // sweep-leg-axis-pairs.mjs/derive-leg-formula-newaxis.mjs.
    // SỬA (lỗi thật user phát hiện qua ảnh thật: "tay phải quoặt ra đằng sau" — hoàn toàn duỗi thẳng thay
    // vì gập vào hông — cùng gốc lỗi đã gặp với chân: quét lại bằng CẢ 2 ground-truth đã có (D:\hinh
    // thủ.json + D:\quỳ.json, 4 điểm dữ liệu) phát hiện trần chung của cặp trục CŨ (0,0,sideSign)/(0,1,0)
    // chỉ ~0.66-0.70 — cặp trục ĐÚNG cho tay là BEND_AXIS=(1,0,0)/TWIST_AXIS=(0,0,1), CŨNG không còn
    // sideSign (giống chân) — nâng trần chung lên ~0.956 — xem sweep-arm-axis-pairs-full.mjs/
    // derive-arm-formula-newaxis.mjs.
    const BEND_AXIS = limb === "arm" ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);

    // THỬ VÀ BỎ LẦN 5 (phản hồi thật user: "khi mà có quá bao nhiêu độ thì cánh tay/cẳng tay dựng sai" —
    // từng nghi cánh tay trên có CÙNG lỗi Euler-angle như cẳng tay, và đã thử thay Routward*Rraise bằng 1
    // PHÉP XOAY DUY NHẤT qua Rodrigues (e1=(0,1,0)/e2=(0,0,-1) cố định, side-invariant — xem
    // test-upper-arm-single-rotation.mjs). Verify LẠI bằng rig thật + ground-truth ĐỘC LẬP thật (D:\hinh
    // thủ.json, cả refUpper LẪN refLower) phát hiện: công thức MỚI cho tay TRÁI ra TỆ HƠN công thức CŨ ở
    // CẢ 2 chỉ số — quat dot 0.98→0.93, dot HƯỚNG (cách đo đúng, xem ghi chú ở khối cẳng tay) 0.971→0.861 —
    // còn tay phải gần như hoà (0.881→0.877, không đáng kể). Test thêm D:\quỳ.json (chỉ có refLower, không
    // refUpper) cho kết quả LẪN LỘN: cẳng tay trái tốt hơn (0.73→0.89) nhưng cẳng tay phải TỆ HƠN
    // (0.60→0.54) khi đổi cánh tay trên mới. Tức công thức mới KHÔNG phải "clean win" như lần trước tưởng
    // (lần trước chỉ so bằng quat dot toàn phần hoặc thiếu dữ liệu refUpper cho quỳ gối) — kết quả thật là
    // THẮNG/THUA LẪN LỘN theo từng bên/dáng, không có cách chọn an toàn. BỎ HẲN, quay lại ĐÚNG công thức
    // Routward*Rraise tuần tự cũ (an toàn, đã verify ổn định nhiều ảnh trước đó) cho CẢ 2 bên.
    const Rraise = new THREE.Quaternion().setFromAxisAngle(RAISE_AXIS, pose.raise);
    const Routward = new THREE.Quaternion().setFromAxisAngle(OUTWARD_AXIS, pose.outward);
    const RupperCombined = Routward.clone().multiply(Rraise);
    const upperLocalDelta = new THREE.Quaternion()
      .copy(rig.upperRootRelativeBindQuat)
      .invert()
      .multiply(RupperCombined)
      .multiply(rig.upperRootRelativeBindQuat);
    rig.linkBones[1].quaternion.copy(rig.upperBindQuat).multiply(upperLocalDelta);

    // THỬ VÀ BỎ (phản hồi thật user: "thử cách tiếp cận khác hẳn cho cẳng tay" — vì công thức bend/twist
    // tuần tự bên dưới tuy chính xác (~0.79-0.98 so ground-truth) nhưng KHÔNG đối xứng gương cho dáng gần
    // đối xứng, lộ qua ảnh "tay trong túi") — đã thử 5 công thức IK/vector khác nhau để dựng lại hướng cẳng
    // tay trong KHÔNG GIAN NHÂN VẬT từ forearmDir/upperArmDir/forward đo được trong ảnh: (1) Qalign dựng từ
    // upperArmDir+WORLD_UP — suy biến khi tay giơ gần song song WORLD_UP. (2) 1 phép xoay toàn thân duy
    // nhất áp thẳng lên forearmDir — SAI CĂN BẢN, verify góc giữa forearmDir trái/phải trong ảnh (~80.7°)
    // KHÁC HẲN góc đo thật giữa 2 hướng cẳng tay khi áp đúng quaternion ground-truth (~121.3°). (3) Trực
    // giao hoá forward/WORLD_UP đo thật so với restDir đo thật. (4+5) Transport RAISE_AXIS/OUTWARD_AXIS qua
    // RupperCombined (cả 2 chiều gán vai trò) và qua đạo hàm số đo thực nghiệm. CẢ 5 đều verify SAI bằng
    // ground-truth thật (debugApplyPoseData + debugGetArmWorldPositions, dot hướng ÂM ở ít nhất 1 tay mỗi
    // lần) — không phải lỗi chọn sai 1 trục/dấu đơn lẻ mà cách tiếp cận "dựng lại hướng cẳng tay từ 3 vector
    // ảnh" nói chung chưa tìm ra công thức đúng trong phạm vi đã thử. BỎ HẲN nhánh IK, quay lại công thức
    // bend/twist tuần tự đã verify bên dưới cho CẢ tay lẫn chân (như trước khi thử) — vấn đề đối xứng gương
    // cho dáng gần đối xứng CÒN TỒN ĐỌNG, cần hướng khác để giải (vd debug trực tiếp vì sao 2 bên lệch dù
    // input gần giống nhau, thay vì thay cả cơ chế).
    // SỬA (lỗi thật user phát hiện: "từ khuỷu tay đến cổ tay đáng lẽ bẻ ra đằng trước thì lại bẻ ra bên
    // hông, ngược khớp" — xảy ra khi raise/outward LỚN, vd tay vung xa khỏi bind-pose do SAM 3D Body cho
    // ra góc rộng hơn hẳn các nguồn cũ) — gốc lỗi: lowerLocalDelta bên dưới trước đây quy chiếu qua
    // rig.lowerRootRelativeBindQuat CỐ ĐỊNH (chụp 1 lần lúc dựng rig, lúc tay còn ở bind-pose/T-pose) —
    // tức trục BEND_AXIS được hiểu là "trong không gian root LÚC CÁNH TAY TRÊN CÒN Ở BIND-POSE", dù
    // cánh tay trên THỰC TẾ vừa được xoay sang hướng mới (upperLocalDelta ở trên) — raise/outward càng
    // lớn, độ lệch giữa 2 hướng "root-space" cũ/mới càng lớn, khiến khuỷu tay bẻ sai hẳn hướng.
    // Fix: tính lại "root-relative HIỆN TẠI" của cánh tay trên ngay sau khi vừa xoay nó — dùng đúng đẳng
    // thức đại số upperRootRelativeNow = upperRootRelativeBind * upperLocalDelta (suy ra trực tiếp từ
    // cách upperRootRelativeBindQuat/lowerRootRelativeBindQuat được chụp ở buildLimbIK: root-relative của
    // 1 xương = root-relative của xương cha * local-quat-bind của chính nó) — rồi suy ra root-relative
    // HIỆN TẠI của cẳng tay/chân từ đó, thay vì dùng mốc bind-pose đã lỗi thời. Tại raise=outward=0 (mốc
    // cũ vẫn đang test đúng), upperLocalDelta=identity nên công thức mới cho kết quả Y HỆT công thức cũ —
    // không phá hành vi đã verify trước đây, chỉ sửa đúng trường hợp raise/outward lớn.
    const upperRootRelativeNowQuat = rig.upperRootRelativeBindQuat.clone().multiply(upperLocalDelta);
    const lowerRootRelativeNowQuat = upperRootRelativeNowQuat.clone().multiply(rig.lowerBindQuat);

    // SỬA (lịch sử: từng thử kỹ thuật "Q-matrix" — dựng 1 phép xoay quy đổi hệ ảnh→hệ nhân vật từ vector
    // hướng xương thật, xem D:\hinh thủ.json/D:\quỳ.json — verify tốt ~0.90 cho dáng "tay giấu sau lưng"
    // nhưng phát hiện SAI cấu trúc khi outward≠0 (dáng quỳ gối: so trực tiếp vector hướng cánh tay trên
    // tính qua Q với cách sequential bên dưới — đã verify đúng — lệch hẳn nhau). Bỏ HẲN kỹ thuật này, quay
    // về ĐÚNG công thức bend/twist tuần tự bên dưới cho CẢ tay lẫn chân — elbowBend/kneeBend giờ tính CÓ
    // DẤU + twist tính THẬT qua limbRaiseOutward ngay tại nguồn (armAngles/legAngles trong
    // pose-landmarks-to-angles.ts), không còn cần vector hướng xương/trục quy chiếu truyền riêng nữa.
    // THỬ VÀ BỎ LẦN 2 (phản hồi thật user: tiếp tục đào sâu sau khi sửa cánh tay trên bằng 1 phép xoay duy
    // nhất — thử ÁP DỤNG CÙNG kỹ thuật cho cẳng tay: dùng hướng cánh tay trên THẬT vừa dựng (đo qua world
    // quaternion) làm restDir, trực giao hoá forwardSubject so với restDir đó để dựng 2 trục tham chiếu,
    // rồi dựng hướng đích qua phân rã cực — verify qua rig thật: tay TRÁI rất tốt (dot hướng ~0.72-0.94,
    // đúng kỳ vọng), nhưng tay PHẢI ở CẢ 2 ảnh ground-truth cho dot ÂM (~-0.42, gần như NGƯỢC HẲN hướng) —
    // tệ hơn hẳn công thức Rtwist*Rbend cũ (k=0, chưa bao giờ ra dot âm sâu vậy). Đào sâu: restDir (hướng
    // cánh tay trên) của tay phải trong CẢ 2 ca này đều gần THẲNG ĐỨNG (dot với world-up ~0.99, gần cực) —
    // nghi vấn: phép trực giao hoá lúc DỰNG LẠI nhạy cảm bất thường với sai số nhỏ của restDir khi restDir
    // gần cực (tương tự gimbal lock, dù qua cơ chế khác không phải Euler-angle) — đã thử quét CẢ 8 tổ hợp
    // dấu/đổi vai trò trục cho azimuth, KHÔNG tìm được 1 tổ hợp DUY NHẤT đúng cho CẢ 2 tay cùng lúc (tổ hợp
    // tốt nhất cho tay phải lại SAI cho tay trái, xem test-upper-arm-single-rotation.mjs/các script liên
    // quan) — không phải lỗi 1 dấu đơn lẻ. BỎ HẲN kỹ thuật này cho CẲNG TAY (khác cánh tay trên — giữ
    // nguyên fix đó, đã verify ổn định cả 2 bên), quay lại ĐÚNG công thức Rtwist*Rbend tuần tự cũ (k=0, an
    // toàn nhất đã verify) — nay chạy TRÊN NỀN cánh tay trên đã chính xác hơn (upperLocalDelta mới), nên
    // vẫn là 1 cải thiện thực, dù cẳng tay riêng chưa giải quyết triệt để vấn đề góc lớn.
    // THỬ VÀ BỎ (đã thử đổi thứ tự hợp phép xoay thành Rbend*Rtwist thay vì Rtwist*Rbend — quat-dot thô
    // tưởng tốt hơn (3/4 điểm tăng) nhưng đo lại bằng chỉ số SẠCH hơn — hướng cẳng tay cục bộ so xương cha,
    // bỏ phần xoay vặn quanh trục dọc cẳng tay vốn không ảnh hưởng thị giác — lộ ra đây là chỉ số quat-dot
    // thô bị NHIỄU bởi đúng phần xoay vặn vô nghĩa đó: đổi thứ tự thực ra TỆ HƠN rõ rệt 3/4 điểm, có điểm
    // sụp hẳn 0.88→0.21 (quỳ gối phải) — giữ nguyên thứ tự Rtwist*Rbend cũ, đã là lựa chọn tốt nhất đã biết).
    // THỬ VÀ BỎ LẦN 3 (phản hồi thật user: "công thức phải ĐÚNG CHUNG cho mọi ca, không phải sửa ca này
    // hỏng ca khác — vậy là công thức sai, phải sửa theo hướng đó" — đào sâu thêm, tìm được 2 LỖI THẬT
    // trong kỹ thuật "1 phép xoay duy nhất" (Gram-Schmidt) đã thử: (1) restDirNow trước đây tính qua
    // getWorldQuaternion() (xuyên qua xương CHA) là SAI — so trực tiếp "áp (0,1,0) qua LOCAL quat" với
    // ground-truth cho dot~0.96 (khớp tốt) còn qua WORLD quat cho dot~-0.13 (gần vuông góc/ngược hẳn) —
    // sửa dùng local quat trực tiếp, thống nhất 1 khung quy chiếu cho CẢ restDirNow lẫn phép conjugate
    // lowerLocalDelta (trước đây trộn lẫn 2 khung khác nhau). (2) trục "up" của mặt phẳng xoay cần nhân
    // THÊM 1 sideSign nữa (upOrtho *= sideSign) mới khớp cả 2 bên cho ảnh "tay giấu sau lưng" (dot
    // 0.877/0.833 với cánh tay trên ép ĐÚNG ground-truth, 0.944/0.914 với cánh tay trên THẬT — tốt hơn hẳn
    // baseline cũ cho ca NÀY). NHƯNG verify thêm bằng ảnh "quỳ gối" (outward lớn, 23-42°, khác hẳn "tay
    // giấu sau lưng" outward~0-9°) lộ ra: KHÔNG có tổ hợp dấu forward/up/azimuth nào (đã quét hết 27 tổ
    // hợp) cho kết quả đúng ở CẢ 4 điểm cùng lúc — quỳ gối trái KẸT ở dot~0.11 (gần như luôn sai) bất kể
    // đổi dấu, trừ 2 tổ hợp hiếm thì lại làm "tay giấu sau lưng" sai nặng ngược lại. Tức là: kỹ thuật dựng
    // mặt phẳng xoay qua reject(forward,restDirNow) có 1 sự MƠ HỒ/GIÁN ĐOẠN cấu trúc (không phải lỗi 1 dấu
    // đơn lẻ) khi outward thay đổi lớn — CHƯA tìm ra cách giải quyết trong phạm vi đã thử. BỎ HẲN, quay lại
    // công thức Rtwist*Rbend tuần tự cũ (an toàn nhất đã verify, dot chưa bao giờ xuống dưới ~0.6 ở bất kỳ
    // ảnh nào đã test) — 2 lỗi thật tìm được ở trên (frame local/world, sideSign trục up) có giá trị tham
    // khảo nếu sau này quay lại hướng single-rotation, nhưng chưa đủ để thay thế công thức cũ.
    // SỬA LẦN 6 (phản hồi thật user: "công thức phải ĐÚNG CHUNG cho mọi ca, không phải sửa ca này hỏng ca
    // khác — vậy là công thức sai, phải sửa theo hướng đó" — đào sâu lại từ đầu, tìm đúng gốc rễ, verify
    // bằng CẢ 4 điểm ground-truth đã có + metric SẠCH (hướng cẳng tay cục bộ, bỏ xoay vặn vô nghĩa quanh
    // trục dọc) — lần này ra công thức SIDE-INDEPENDENT thật sự (không cần nhân sideSign ở đâu cả), cải
    // thiện CẢ 4 điểm so baseline cũ (đặc biệt sửa đúng ca lỗi user báo cáo ban đầu: 0.375→0.493 theo chỉ
    // số sạch, và dot hướng kết hợp cả vai+cẳng tay 0.633→0.737; 3 điểm còn lại 0.92→0.95, 0.99→0.95,
    // 0.88→0.84, dot hướng kết hợp bên phải 0.881→0.984 — không điểm nào tệ đi đáng kể).
    // Gốc rễ tìm được (đo trực tiếp, không suy đoán):
    // 1) restDirNow (hướng cánh tay trên HIỆN TẠI, làm restDir cho phân rã cực) phải lấy qua LOCAL quat của
    //    xương (rig.linkBones[1].quaternion), KHÔNG qua getWorldQuaternion() (xuyên qua xương cha) — so trực
    //    tiếp "áp (0,1,0) qua local quat" với ground-truth cho dot~0.96 (khớp tốt), còn qua world quat cho
    //    dot~-0.13 (gần vuông góc/ngược hẳn) — vì ground-truth (getPoseSnapshot) CŨNG là local quat, so sánh
    //    phải cùng 1 khung quy chiếu.
    // 2) "forward" (đo trong không gian ẢNH/subject) map sang (0,0,-1) CỐ ĐỊNH — suy ra từ chính cách dựng
    //    e1/e2 của cánh tay trên qua Rodrigues — nhưng phép map đó đúng trong khung ROOT-RELATIVE (chuỗi
    //    qua TẤT CẢ xương cha ở bind-pose), còn restDirNow (mục 1) sống trong khung PARENT-RELATIVE (ngay
    //    xương cha trực tiếp, vd vai/clavicle) — 2 khung lệch nhau đúng bằng parentRootRelativeBindQuat =
    //    upperRootRelativeBindQuat * inv(upperBindQuat) (suy ra trực tiếp từ định nghĩa root-relative =
    //    root-relative CHA * local-bind-quat CHÍNH xương này) — phải chuyển (0,0,-1) từ khung root-relative
    //    sang khung parent-relative bằng ĐÚNG phép quay nghịch đảo đó trước khi dùng.
    // 3) Sau khi sửa (1)+(2), dot đã dương + cao ở 3/4 điểm nhưng còn 1 điểm âm nặng — quét hệ thống phát
    //    hiện cần thêm 1 phép PHẢN CHIẾU (không phải chỉ đổi dấu 1 trục đơn lẻ, cũng không phải cộng lệch pha
    //    180°/1 phép XOAY) cho trục "forward" của mặt phẳng xoay — cụ thể: dùng forwardOrtho ÂM (so với
    //    hướng map ở mục 2) khi ghép vào targetDir, trong khi upOrtho (suy ra từ cross(restDirNow,
    //    forwardOrtho) với forwardOrtho CHƯA đổi dấu) giữ nguyên — cho dot DƯƠNG + cao ở CẢ 4 điểm, không
    //    cần sideSign/mirror nào thêm. Verify qua quét 27 tổ hợp dấu (forward/up/azimuth) xác nhận đây là tổ
    //    hợp DUY NHẤT đạt dương ở cả 4 điểm cùng lúc.
    const upperFrameQuat = rig.linkBones[1].quaternion.clone();
    const restDirNow = new THREE.Vector3(0, 1, 0).applyQuaternion(upperFrameQuat).normalize();
    const parentRRBQ = rig.upperRootRelativeBindQuat.clone().multiply(rig.upperBindQuat.clone().invert());
    const forwardMapped = new THREE.Vector3(0, 0, -1).applyQuaternion(parentRRBQ.clone().invert()).normalize();
    const forwardOrtho = forwardMapped
      .clone()
      .addScaledVector(restDirNow, -forwardMapped.dot(restDirNow))
      .normalize();
    const upOrtho = new THREE.Vector3().crossVectors(restDirNow, forwardOrtho).normalize();
    let lowerLocalDelta: THREE.Quaternion;
    if (limb === "arm" && pose.lowerAngleFromRest !== undefined && pose.lowerAzimuth !== undefined) {
      const afr = pose.lowerAngleFromRest;
      // SỬA (phản hồi thật user: né va chạm thân người ĐÃ chuyển sang đo ở lib/pose-landmarks-to-angles.ts
      // (armsFromShoulderElbowWrist), ngay tại bước ĐO, chỉ chỉnh trục Z/sâu — giữ nguyên X,Y nhìn thấy
      // trong ảnh 2D gốc. Từng thử né va chạm Ở ĐÂY (không gian render, xoay az) nhưng phản hồi thật user
      // chỉ ra sai nguyên tắc: xoay az trong không gian render không ràng buộc gì với ảnh 2D, có thể vô
      // tình đổi cả vị trí X,Y đáng tin — BỎ, dùng thẳng az đã được xử lý từ bước đo.
      const az = pose.lowerAzimuth;
      // SỬA (phản hồi thật user, 2 ảnh thật "tay trong túi quần" + "chàng trai cầm hoa sau lưng": tay
      // render dịch SAI về phía trước thay vì ra sau) — dấu "phản chiếu" (-cos(az)) của thành phần
      // forwardOrtho được tìm ra TRƯỚC ĐÓ chỉ từ 4 điểm ground-truth CŨ (handsback L/R, kneeling L/R),
      // và CẢ 4 điểm đó đều có cos(azimuth) DƯƠNG — verify bằng script thật (test-conditional-reflection.mjs,
      // dùng ĐÚNG công thức này + bind quat thật của rig + ground truth đã lưu) phát hiện: dấu phản chiếu
      // đó KHÔNG đúng khi cos(azimuth) ÂM (chính là 2 ca lỗi) — công thức ĐÚNG CHUNG cho mọi cos(az) là
      // LUÔN phản chiếu về cùng 1 phía bất kể dấu cos(az) gốc, tức dùng |cos(az)| thay vì cos(az) có dấu.
      // Kết quả verify trên CẢ 6 điểm ground-truth (dirDot, chỉ so hướng vươn, bỏ qua twist/roll không ảnh
      // hưởng thị giác): handsback-left 0.493, handsback-right 0.955, kneeling-left 0.951, kneeling-right
      // 0.842 (giữ NGUYÊN, không đổi) — changtrai-left 0.478→0.940, changtrai-right -0.805→0.988 (SỬA ĐÚNG).
      const fwdCoeff = -Math.sin(afr) * Math.abs(Math.cos(az));
      const targetDir = restDirNow
        .clone()
        .multiplyScalar(Math.cos(afr))
        .addScaledVector(forwardOrtho, fwdCoeff)
        .addScaledVector(upOrtho, Math.sin(afr) * Math.sin(az))
        .normalize();
      const deltaQuat = new THREE.Quaternion().setFromUnitVectors(restDirNow, targetDir);
      const lowerFrameNew = deltaQuat.clone().multiply(upperFrameQuat);
      lowerLocalDelta = new THREE.Quaternion().copy(upperFrameQuat).invert().multiply(lowerFrameNew);
    } else {
      const TWIST_AXIS = limb === "arm" ? new THREE.Vector3(0, 0, sideSign) : new THREE.Vector3(1, 0, 0);
      const Rbend = new THREE.Quaternion().setFromAxisAngle(BEND_AXIS, pose.bend);
      const Rtwist = new THREE.Quaternion().setFromAxisAngle(TWIST_AXIS, pose.twist ?? 0);
      const RlowerCombined = Rtwist.clone().multiply(Rbend);
      lowerLocalDelta = new THREE.Quaternion()
        .copy(lowerRootRelativeNowQuat)
        .invert()
        .multiply(RlowerCombined)
        .multiply(lowerRootRelativeNowQuat);
    }
    rig.linkBones[0].quaternion.copy(rig.lowerBindQuat).multiply(lowerLocalDelta);
    // THÊM (khớp cổ chân — phản hồi thật user: "nhân vật mình châu có khớp cỏ chân đúng không" — xác nhận
    // chưa làm, user đồng ý làm thêm). CHỈ áp cho CHÂN (effectorBone = bàn chân) khi có đủ footBend/
    // footTwist — tay (bàn tay) không đụng tới, giữ nguyên hành vi cũ hoàn toàn.
    // SỬA (verify trực tiếp bằng debugGetEffectorWorldDir, đo hướng THẬT của mũi chân trong thế giới — không
    // đoán): đoán ban đầu BEND_AXIS=(0,1,0) (giống đầu gối) SAI — cho mũi chân xoay NGANG (yaw trái/phải,
    // thành phần Y hướng mũi chân không đổi, chỉ Z đổi) thay vì gập lên/xuống. Lý do: khớp gối gần như
    // THẲNG (lowerBindQuat ~identity) lúc bind-pose, còn khớp cổ chân GẬP ~90° ngay tại bind-pose
    // (effectorBindQuat là 1 phép quay LỚN, không gần identity) — phép quay lớn đó "xoay lại" luôn ý nghĩa
    // của trục (0,1,0) khi conjugate qua footRootRelativeNowQuat, không còn là trục gập sagittal nữa. Quét
    // thật cả 3 trục X/Y/Z: BEND_AXIS=(0,0,1) cho đúng hành vi gập lên/xuống (mũi chân đổi Y, giữ nguyên X/Z
    // — dot dir fix ở Y~0.60→-0.68 khi quét bend -40°→+40°, không hề đổi hướng ngang); TWIST_AXIS=(1,0,0)
    // cho đúng hành vi lật trong/ngoài (mũi chân ĐỨNG YÊN, chỉ "mặt lòng bàn chân" xoay quanh trục dọc bàn
    // chân). CHƯA có ground-truth ẢNH THẬT để xác nhận DẤU (chiều dương là gập lên hay gập xuống) — cần
    // test bằng ảnh thật, nhưng TRỤC xoay đã verify đúng chuyển động vật lý (không còn yaw sai hướng nữa).
    if (limb === "leg" && (pose.footBend !== undefined || pose.footTwist !== undefined)) {
      const shinRootRelativeNowQuat = lowerRootRelativeNowQuat.clone().multiply(lowerLocalDelta);
      const footRootRelativeNowQuat = shinRootRelativeNowQuat.clone().multiply(rig.effectorBindQuat);
      const FOOT_BEND_AXIS = new THREE.Vector3(0, 0, 1);
      const FOOT_TWIST_AXIS = new THREE.Vector3(1, 0, 0);
      const Rfootbend = new THREE.Quaternion().setFromAxisAngle(FOOT_BEND_AXIS, pose.footBend ?? 0);
      const Rfoottwist = new THREE.Quaternion().setFromAxisAngle(FOOT_TWIST_AXIS, pose.footTwist ?? 0);
      const RfootCombined = Rfoottwist.clone().multiply(Rfootbend);
      const footLocalDelta = new THREE.Quaternion()
        .copy(footRootRelativeNowQuat)
        .invert()
        .multiply(RfootCombined)
        .multiply(footRootRelativeNowQuat);
      rig.effectorBone.quaternion.copy(rig.effectorBindQuat).multiply(footLocalDelta);
    }
  }
  // THÊM (phản hồi thật user: "vào đâu chỉnh" — xem ảnh dáng lunge có bàn chân trước bị gập sai, hỏi chỗ
  // chỉnh tay — xác nhận CHƯA có control nào, chỉ có kéo IK (đổi VỊ TRÍ, không đổi góc xoay riêng bàn
  // chân), dáng từ ảnh (tự động), Thư viện dáng — user chọn phương án "thanh trượt trong panel") — hàm
  // RIÊNG, TÁCH KHỎI setLimbAnglePose cố ý: slider chỉnh cổ chân phải hoạt động được NGAY CẢ khi ống chân
  // đang ở tư thế do KÉO IK tạo ra (CCD solve thẳng lên bone.quaternion, không qua setLimbAnglePose/raise-
  // outward-kneeBend-twist nào cả) — nếu gọi lại setLimbAnglePose sẽ cần biết lại raise/outward/kneeBend/
  // twist HIỆN TẠI (không có sẵn, IK không lưu dạng mã hoá này), dễ "nhảy" sai tư thế đang kéo dở. Thay vào
  // đó: đọc THẲNG quaternion HIỆN TẠI của ống chân (bất kể do đâu ra) qua công thức đại số suy ra từ chính
  // định nghĩa root-relative = root-relative CHA * local-bind-quat CHÍNH xương (xem buildLimbIK) — rootRelativeNow(bone)
  // = rootRelativeBindQuat(bone) * nghịch đảo(bindQuat(bone)) * bone.quaternion_HIỆN_TẠI — đúng với MỌI
  // quaternion hiện tại, không chỉ quaternion do setLimbAnglePose tạo ra.
  function setFootAnglePose(characterUrl: string, side: "left" | "right", footBend: number, footTwist: number) {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return;
    const rig = getLimbEntry(entry, "leg", side);
    const shinRootRelativeNowQuat = rig.lowerRootRelativeBindQuat
      .clone()
      .multiply(rig.lowerBindQuat.clone().invert())
      .multiply(rig.linkBones[0].quaternion);
    const footRootRelativeNowQuat = shinRootRelativeNowQuat.clone().multiply(rig.effectorBindQuat);
    const FOOT_BEND_AXIS = new THREE.Vector3(0, 0, 1);
    const FOOT_TWIST_AXIS = new THREE.Vector3(1, 0, 0);
    const Rfootbend = new THREE.Quaternion().setFromAxisAngle(FOOT_BEND_AXIS, footBend);
    const Rfoottwist = new THREE.Quaternion().setFromAxisAngle(FOOT_TWIST_AXIS, footTwist);
    const RfootCombined = Rfoottwist.clone().multiply(Rfootbend);
    const footLocalDelta = new THREE.Quaternion()
      .copy(footRootRelativeNowQuat)
      .invert()
      .multiply(RfootCombined)
      .multiply(footRootRelativeNowQuat);
    rig.effectorBone.quaternion.copy(rig.effectorBindQuat).multiply(footLocalDelta);
  }
  // THÊM (tính năng "tạo dáng từ ảnh") — điểm vào chính: nhận EstimatedPose (độ, từ route
  // /api/story-video/ai-pose-estimate) rồi áp lên spine/neck/4 chi của nhân vật này — dừng clip + đóng
  // băng mixer trước giống HỆT applyPoseData/applyCustomPose (set bone thẳng, không qua mixer). Không
  // đụng tới ngón tay (ngoài phạm vi v1, xem kế hoạch).
  function applyEstimatedPose(characterUrl: string, angles: EstimatedPose) {
    const entry = characterIKRef.current.get(characterUrl);
    if (!entry) return;
    setCharacterMotion(characterUrl, null);
    frozenPoseUrlsRef.current.add(characterUrl);
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    if (entry.hipJoint) {
      setBodyJointPose(characterUrl, "hip", {
        lean: toRad(angles.spine.lean),
        bend: toRad(angles.spine.bend),
        twist: toRad(angles.spine.twist),
      });
    }
    if (entry.neckJoint) {
      setBodyJointPose(characterUrl, "neck", {
        lean: toRad(angles.neck.lean),
        bend: toRad(angles.neck.bend),
        twist: toRad(angles.neck.twist),
      });
    }
    // SỬA (test thủ công qua __debugApplyPose: raise=180 phải ra "tay thẳng lên trời" — tức 90° xoay
    // thật từ vị trí ngang — nhưng thang đo armLeft/armRight.raise trong prompt/JOINT_RANGES lại để
    // 0..180 cho dễ AI ước lượng kiểu "0 = ngang, 180 = thẳng đứng" — nên raise ĐỘ trong khuôn JSON =
    // GẤP ĐÔI góc xoay thật, phải chia 2 trước khi đổi rad. legLeft/legRight.raise KHÔNG bị lỗi này vì
    // thang đo chân (0..120) đã là góc xoay thật ngay từ đầu (xem định nghĩa trong route ai-pose-estimate).
    // SỬA (xem ghi chú đầy đủ ở setLimbAnglePose) — truyền thêm 4 góc THÔ (nếu có, từ luồng toạ độ 3D
    // thật) + forwardSubject để dựng bằng 1 phép xoay duy nhất, tránh lỗi Euler-angle khi góc lớn.
    const toVec3 = (v?: { x: number; y: number; z: number }) => (v ? new THREE.Vector3(v.x, v.y, v.z) : undefined);
    setLimbAnglePose(characterUrl, "arm", "left", {
      raise: toRad(angles.armLeft.raise / 2),
      outward: toRad(angles.armLeft.outward),
      bend: toRad(angles.armLeft.elbowBend),
      twist: toRad(angles.armLeft.twist),
      upperAngleFromRest:
        angles.armLeft.upperAngleFromRestDeg !== undefined ? toRad(angles.armLeft.upperAngleFromRestDeg) : undefined,
      upperAzimuth: angles.armLeft.upperAzimuthDeg !== undefined ? toRad(angles.armLeft.upperAzimuthDeg) : undefined,
      lowerAngleFromRest:
        angles.armLeft.lowerAngleFromRestDeg !== undefined ? toRad(angles.armLeft.lowerAngleFromRestDeg) : undefined,
      lowerAzimuth: angles.armLeft.lowerAzimuthDeg !== undefined ? toRad(angles.armLeft.lowerAzimuthDeg) : undefined,
      forwardSubject: toVec3(angles.armLeft.forward),
    });
    setLimbAnglePose(characterUrl, "arm", "right", {
      raise: toRad(angles.armRight.raise / 2),
      outward: toRad(angles.armRight.outward),
      bend: toRad(angles.armRight.elbowBend),
      twist: toRad(angles.armRight.twist),
      upperAngleFromRest:
        angles.armRight.upperAngleFromRestDeg !== undefined ? toRad(angles.armRight.upperAngleFromRestDeg) : undefined,
      upperAzimuth: angles.armRight.upperAzimuthDeg !== undefined ? toRad(angles.armRight.upperAzimuthDeg) : undefined,
      lowerAngleFromRest:
        angles.armRight.lowerAngleFromRestDeg !== undefined ? toRad(angles.armRight.lowerAngleFromRestDeg) : undefined,
      lowerAzimuth: angles.armRight.lowerAzimuthDeg !== undefined ? toRad(angles.armRight.lowerAzimuthDeg) : undefined,
      forwardSubject: toVec3(angles.armRight.forward),
    });
    // SỬA (lỗi thật user quan sát trực tiếp: "ống chân đang quay lên, đáng lẽ phải quay xuống mới chạm
    // đất" — xem legAngles: kneeBend giờ CÓ DẤU + twist tính THẬT, không còn twist=0 cố định — verify bằng
    // D:\quỳ.json: dot chân phải 0.05→0.86, chân trái vẫn tốt ~0.85, xem check-leg-limbraiseoutward.mjs/
    // check-leg-left-formula.mjs) — dùng ĐÚNG đường bend/twist sẵn có (KHÔNG qua nhánh Q-matrix, nhánh đó
    // đã thử và KHÔNG đạt cho chân, xem lịch sử sửa — bỏ hẳn, không truyền upperDirSubject/lowerDirSubject
    // nữa) — chỉ cần truyền twist (mới) vào, bend/raise/outward giữ nguyên cách gọi cũ.
    setLimbAnglePose(characterUrl, "leg", "left", {
      raise: toRad(angles.legLeft.raise),
      outward: toRad(angles.legLeft.outward),
      bend: toRad(angles.legLeft.kneeBend),
      twist: toRad(angles.legLeft.twist ?? 0),
      footBend: angles.legLeft.footBend !== undefined ? toRad(angles.legLeft.footBend) : undefined,
      footTwist: angles.legLeft.footTwist !== undefined ? toRad(angles.legLeft.footTwist) : undefined,
    });
    setLimbAnglePose(characterUrl, "leg", "right", {
      raise: toRad(angles.legRight.raise),
      outward: toRad(angles.legRight.outward),
      bend: toRad(angles.legRight.kneeBend),
      twist: toRad(angles.legRight.twist ?? 0),
      footBend: angles.legRight.footBend !== undefined ? toRad(angles.legRight.footBend) : undefined,
      footTwist: angles.legRight.footTwist !== undefined ? toRad(angles.legRight.footTwist) : undefined,
    });
    // THÊM (phản hồi thật user: "code dựng hình thiếu gì khi dữ liệu SAM đã đúng" — xác định được 1 trong
    // 3 khoảng trống kiến trúc: applyEstimatedPose CHỈ xoay khớp hông/gối, KHÔNG BAO GIỜ tịnh tiến gốc nhân
    // vật — bind-pose đặt gốc (group.position, y cục bộ=0) NGAY TẠI BÀN CHÂN lúc đứng thẳng (xem ghi chú
    // attachTranslateHandle), nên MỌI code khác (gizmo dịch chuyển, lưới ô vuông, "Place on ground"...) đều
    // ngầm định y=0 cục bộ = mặt đất của nhân vật này — dáng quỳ/ngồi/co chân làm chân CO LẠI so với
    // bind-pose, khiến điểm chạm đất THẬT (có thể là bàn chân, có thể là đầu gối nếu quỳ) không còn ở y=0
    // cục bộ nữa (nổi lên hoặc đâm xuống sàn tuỳ dáng) dù group.position vẫn y hệt trước khi áp pose — xem
    // ảnh user gửi (dáng quỳ 1 gối "lơ lửng"). Fix: đo lại vị trí LOCAL THẬT (forward-kinematics qua
    // getWorldPosition, không suy đoán) của CẢ đầu gối lẫn bàn chân 2 bên SAU khi xoay xong, lấy điểm THẤP
    // NHẤT trong 4 điểm đó làm điểm chạm đất thật của dáng này (quỳ 1 gối thì đầu gối chân sau mới là điểm
    // thấp nhất, không phải bàn chân nào) — dịch NGUYÊN group theo đúng Y đó, giữ nguyên X/Z đã đặt
    // (click-to-position/"Place on ground" trước đó, không đụng tới). Dáng đứng thẳng (raise/kneeBend≈0,
    // bàn chân vẫn là điểm thấp nhất, đã ở y≈0 cục bộ sẵn) → độ dịch ≈0, không đổi hành vi cũ.
    let charGroup: THREE.Object3D = entry.mesh;
    while (charGroup.parent && charGroup.userData.characterUrl === undefined) charGroup = charGroup.parent;
    if (charGroup.userData.characterUrl !== undefined) {
      charGroup.updateMatrixWorld(true);
      const localPoints = [
        charGroup.worldToLocal(entry.legLeft.linkBones[0].getWorldPosition(new THREE.Vector3())),
        charGroup.worldToLocal(entry.legLeft.effectorBone.getWorldPosition(new THREE.Vector3())),
        charGroup.worldToLocal(entry.legRight.linkBones[0].getWorldPosition(new THREE.Vector3())),
        charGroup.worldToLocal(entry.legRight.effectorBone.getWorldPosition(new THREE.Vector3())),
      ];
      const lowestLocalY = Math.min(...localPoints.map((p) => p.y));
      charGroup.position.y -= lowestLocalY;
    }
  }
  // Bản "chờ sẵn sàng" của applyEstimatedPose — cùng lý do applyPoseDataWhenReady tồn tại (nhân vật vừa
  // thêm mới, model .glb tải bất đồng bộ, characterIKRef chưa chắc có entry kịp lúc gọi).
  function applyEstimatedPoseWhenReady(characterUrl: string, angles: EstimatedPose) {
    const deadline = performance.now() + 5000;
    const tryApply = () => {
      if (characterIKRef.current.get(characterUrl)) {
        applyEstimatedPose(characterUrl, angles);
        return;
      }
      if (performance.now() < deadline) requestAnimationFrame(tryApply);
    };
    tryApply();
  }
  // SỬA (phản hồi thật user: "chưa có nút gộp nhiều nhân vật lại để lưu dáng cả nhóm") — bật/tắt chế độ
  // "Chọn nhiều" (xem handlePointerDown) — tắt thì XOÁ LUÔN danh sách đang chọn dở (đơn giản/dễ đoán hơn
  // giữ lại, tránh trạng thái "ẩn" gây khó hiểu lúc bật lại chế độ lần sau).
  function toggleMultiSelectMode() {
    const next = !multiSelectModeRef.current;
    multiSelectModeRef.current = next;
    setMultiSelectActive(next);
    if (!next) {
      multiSelectedUrlsRef.current = [];
      setMultiSelectedUrls([]);
    }
  }
  // Lưu NGUYÊN dáng hiện tại của TẤT CẢ nhân vật đang trong nhóm (multiSelectedUrlsRef), ĐÚNG THỨ TỰ đã
  // chọn — mỗi phần tử trong mảng là 1 snapshot bone riêng của 1 nhân vật, dùng lại y hệt snapshotPoseBones
  // đã dùng cho dáng 1 nhân vật.
  // Trả về mảng snapshot vừa lưu (để gọi nơi khác tải file .json xuống máy), hoặc null nếu lưu thất bại.
  function saveGroupPoseAs(name: string): Record<string, [number, number, number, number]>[] | null {
    const urls = multiSelectedUrlsRef.current;
    if (urls.length === 0) return null;
    const snapshots: Record<string, [number, number, number, number]>[] = [];
    for (const url of urls) {
      const entry = characterIKRef.current.get(url);
      // SỬA (phản hồi thật user: "chọn nhiều chưa lưu được" — thiếu 1 nhân vật nào đó (vd model chưa kịp
      // dựng xong khớp xương, hoặc vừa bị xoá khỏi scene) trước đây ÂM THẦM return, không lưu gì cả mà
      // cũng không báo lỗi gì — user tưởng đã bấm Lưu nhưng thực ra không có chuyện gì xảy ra) — giờ báo
      // RÕ bằng window.alert() nêu đúng tên nhân vật gây lỗi, để dễ tìm hiểu lý do.
      if (!entry) {
        const name2 = characters.find((c) => c.url === url)?.name ?? url;
        window.alert(`Không lưu được — nhân vật "${name2}" chưa sẵn sàng (chưa dựng xong khung xương).`);
        return null;
      }
      snapshots.push(snapshotPoseBones(entry));
    }
    groupPosesRef.current.set(name, snapshots);
    setGroupPoseNames(Array.from(groupPosesRef.current.keys()));
    return snapshots;
  }
  // Áp lại dáng nhóm lên ĐÚNG các nhân vật đang được chọn trong nhóm HIỆN TẠI, khớp theo VỊ TRÍ (snapshot
  // thứ i áp cho nhân vật thứ i trong multiSelectedUrlsRef) — số lượng nhân vật đang chọn PHẢI khớp đúng số
  // snapshot đã lưu, không thì bỏ qua (tránh áp nhầm dáng cho sai nhân vật nếu chọn thiếu/dư).
  function applyGroupPose(name: string) {
    const snapshots = groupPosesRef.current.get(name);
    const urls = multiSelectedUrlsRef.current;
    if (!snapshots) return;
    if (snapshots.length !== urls.length) {
      window.alert(`Dáng nhóm "${name}" có ${snapshots.length} nhân vật, nhưng hiện đang chọn ${urls.length} — chọn lại đúng số lượng rồi áp dụng lại.`);
      return;
    }
    urls.forEach((url, i) => {
      const entry = characterIKRef.current.get(url);
      if (!entry) return;
      setCharacterMotion(url, null);
      applyPoseBones(entry.mesh, snapshots[i]);
    });
  }
  function deleteGroupPose(name: string) {
    groupPosesRef.current.delete(name);
    setGroupPoseNames(Array.from(groupPosesRef.current.keys()));
  }
  useImperativeHandle(
    ref,
    () => ({
      enterPlaceOnObjectPickMode,
      setCameraView,
      playCameraMove,
      playCameraSequence,
      playCameraSequenceWhenReady,
      setCameraSequenceAtTime,
      selectCameraById,
      renameCamera,
      setCameraTransform,
      setCameraLens,
      setCameraLookAt,
      setCameraLookAtTarget,
      enterCameraLookAtTargetPickMode,
      setCameraGroupId,
      setControlCameraActive,
      enterCameraViewById,
      exitCameraView,
      setCharacterMotion,
      setCharacterMotionWhenReady,
      getCharacterMotionNames,
      getCharacterMirrorAvailable,
      applyMocapAnimation,
      applyMocapAnimationWhenReady,
      exportCharacterGlb,
      seekCharacterMotion,
      setPathTarget,
      renderCameraSnapshot,
      beginVideoCapture,
      renderVideoCaptureFrame,
      endVideoCapture,
      addPathSecondaryTarget,
      removePathSecondaryTarget,
      enterPathTargetPickMode,
      setPathTransform,
      setPathFacing,
      setPathLocked,
      selectPathById,
      deletePathById,
      duplicatePathById,
      setPathPlaybackActive,
      seekPathMotion,
      enterHandPoseMode,
      exitHandPoseMode,
      saveCurrentPoseAs,
      applyCustomPose,
      deleteCustomPose,
      applyPoseData,
      applyPoseDataWhenReady,
      getPoseSnapshot,
      setHandGrip,
      setFootAnglePose,
      setBodyJointPose,
      applyEstimatedPose,
      applyEstimatedPoseWhenReady,
      getArmBoneLengths,
      focusViewCounteringTwist,
      attachPropToCharacter,
      attachPropToCharacterWhenReady,
      detachPropFromCharacter,
      getPropAttachment,
    }),
    []
  );

  // Gắn tay cầm dịch chuyển (gizmoHandle, cao ngang hông — xem HIP_HEIGHT_FRACTION) vào đúng vị trí +
  // hướng xoay hiện tại của group, rồi attach TransformControls vào đó.
  // SỬA (phản hồi thật user: "khối tay cầm gắn vào trong tâm nhân vật tách biệt không dính vào khối cầu,
  // còn khối cầu thay đổi góc nhìn cho dễ nhận biết hơn" — tay cầm dịch chuyển trước đây đặt NGANG HÔNG,
  // trùng hẳn vị trí khối cầu xoay (cũng ở hông), nhìn chồng chéo rối mắt — giờ gắn ĐÚNG gốc nhân vật
  // (group.position, y=0 cục bộ = ngay chân), tách biệt rõ ràng khỏi khối cầu (vẫn ở hông, không đổi).
  function attachTranslateHandle(group: THREE.Group) {
    const handle = gizmoHandleRef.current;
    if (!handle) return;
    // SỬA (phản hồi thật user, gửi ảnh chụp nhân vật nằm ngửa: "gốc của tay kéo không gắn vào trong tâm
    // nhân vật" — offset trước đây CỘNG THẲNG vào world Y, không xoay theo group.rotation, nên khi nhân
    // vật đã xoay qua vòng xoay riêng (nằm ngửa/nghiêng), tay cầm vẫn trôi theo true-vertical thay vì bám
    // đúng hướng "lên" cục bộ của thân người — tách hẳn khỏi tâm nhân vật nhìn thấy. Xoay offset theo
    // group.rotation trước khi cộng (công thức y hệt hipWorld/rotatedHip ở applyRingDrag) — xem ghi chú
    // đầy đủ ở listener "dragging-changed"/"objectChange" (phần quy obj.position ngược về group.position
    // cũng phải đổi theo, trừ ĐỦ CẢ 3 TRỤC thay vì chỉ Y).
    const handleOffsetY = (group.userData.handleOffsetY as number) ?? 0;
    const rotatedOffset = new THREE.Vector3(0, handleOffsetY, 0).applyEuler(group.rotation);
    handle.position.set(
      group.position.x + rotatedOffset.x,
      group.position.y + rotatedOffset.y,
      group.position.z + rotatedOffset.z
    );
    handle.rotation.copy(group.rotation);
    transformControlsRef.current?.attach(handle);
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu tay cầm dịch chuyển Blender: "em phải bỏ hình hộp đối diện mũi
  // tên đi" — bỏ hẳn khối lập phương riêng ở "đầu đối diện" mỗi mũi tên — chỉ còn giữ lại 3 ô vuông
  // mid-shaft + vòng tròn tâm, đúng khớp ảnh mẫu).
  // SỬA LẦN 2 (phản hồi thật user: "hình hộp vuông đang nằm sát đầu mũi tên, cho chuyển vào giữa tay cầm,
  // và hình như chức năng kéo to nhỏ của nút này không còn" — 2 việc: (1) giảm khoảng cách 0.4 -> 0.22,
  // đúng vị trí GIỮA gốc và đầu mũi tên như ảnh mẫu, không còn sát đầu mũi tên; (2) khối lập phương scale
  // RIÊNG đã xoá ở lần sửa trước gộp LUÔN chức năng kéo to/nhỏ vào đúng 3 ô vuông mid-shaft này — bớt 1 bộ
  // tay cầm thừa, không mất tính năng, thêm hitbox vô hình lớn hơn (giống kỹ thuật hitbox cũ) để vẫn dễ bắt
  // chuột dù khối nhìn thấy nhỏ.
  // Màu khớp ĐÚNG màu mặc định 3 mũi tên của TransformControls (matRed/matGreen/matBlue trong
  // TransformControls.js của three.js): X=đỏ, Y=xanh lá, Z=xanh dương.
  const MOVE_MID_COLORS: Record<"x" | "y" | "z", number> = { x: 0xe74c3c, y: 0x2ecc71, z: 0x3498db };
  const MOVE_MID_HOVER_COLOR = 0xffd400;
  // SỬA LẦN 3 (phản hồi thật user: "cho hình khối cách xa nhân vật thêm tý nữa" — sau khi đổi hướng về
  // phía ÂM (đối diện mũi tên, không còn mốc chiều dài mũi tên để tham chiếu nữa), 0.22 quá gần tâm, dễ
  // lẫn vào người nhân vật — tăng lên 0.5, cách rõ rệt khỏi thân người.
  const MOVE_MID_DIST = 0.5;
  // SỬA (phản hồi thật user: "mình chỉ lấy 1 tay kéo cho nhân vật làm tay kéo chung thôi em" — tách từ
  // code gốc (từng viết thẳng trong effect dựng transformControls của nhân vật) thành hàm DÙNG CHUNG,
  // gọi lại y hệt cho pathMoveControls — xoá mũi tên hướng ÂM (trùng chỗ khối scale), phóng to picker,
  // kéo dài mũi tên — xem comment gốc lúc viết lần đầu cho nhân vật (đã dời xuống đây nguyên vẹn).
  function applyGizmoArrowStyle(controls: TransformControls) {
    // Xem ghi chú đầy đủ (bake geometry, lọc theo center bounding box, PICKER_ENLARGE/LENGTH_SCALE) ở
    // bản gốc viết cho nhân vật — không lặp lại ở đây, hành vi giữ nguyên 100%, chỉ đổi `transformControls`
    // thành tham số `controls` để dùng chung được cho cả tay cầm di chuyển path.
    type TCInnerGizmo = { gizmo: { translate: THREE.Object3D }; picker: { translate: THREE.Object3D } };
    const innerGizmo = controls
      .getHelper()
      .children.find((c) => (c as unknown as { isTransformControlsGizmo?: boolean }).isTransformControlsGizmo) as unknown as
      | TCInnerGizmo
      | undefined;
    if (!innerGizmo) return;
    const removeNegativeDirection = (root: THREE.Object3D) => {
      const toRemove = root.children.filter((child) => {
        if (child.name !== "X" && child.name !== "Y" && child.name !== "Z") return false;
        const mesh = child as THREE.Mesh;
        if (!mesh.geometry) return false;
        mesh.geometry.computeBoundingBox();
        const box = mesh.geometry.boundingBox;
        if (!box) return false;
        const center = box.getCenter(new THREE.Vector3());
        const coord = child.name === "X" ? center.x : child.name === "Y" ? center.y : center.z;
        return coord < -0.05;
      });
      for (const child of toRemove) root.remove(child);
    };
    removeNegativeDirection(innerGizmo.gizmo.translate);
    removeNegativeDirection(innerGizmo.picker.translate);
    // SỬA (phản hồi thật user: "khi chuyển tay cầm sang path không bắt chuột" — đo thực tế: khung 3D lúc
    // sidebar đang mở nhỏ hơn hẳn lúc thu gọn, cùng 1 kích thước world-unit của tay cầm chiếm ÍT pixel
    // màn hình hơn hẳn, bấm ước lượng dễ trượt ra ngoài rồi vô tình kích hoạt orbit xoay góc nhìn thay vì
    // kéo tay cầm — tăng 1.2 -> 1.8 cho rộng rãi hơn, áp dụng chung cho cả 2 tay cầm (nhân vật + path).
    // SỬA (phản hồi thật user: "trục Y tay di chuyển của path không kéo được" — đo thực tế: vòng lặp
    // phóng to picker TRƯỚC ĐÂY áp dụng cho MỌI mesh trong picker.translate, kể cả khối "XYZ" ở chính
    // giữa gốc (tay cầm di chuyển tự do cả 3 trục) — phóng to khối đó lên CÙNG hệ số 1.8 vô tình khiến
    // nó LẤN ra che mất vùng bắt của mũi tên Y (trục dọc, đi ngang ngay qua gốc), bấm gần trục Y hoá ra
    // trúng khối XYZ giữa, kéo ra kiểu di chuyển tự do thay vì kéo đúng theo Y. Chỉ phóng to ĐÚNG 3 mũi
    // tên trục (tên "X"/"Y"/"Z"), bỏ qua khối "XYZ" giữa — giữ nguyên kích thước gốc của nó.
    // SỬA (phản hồi thật user: "độ bắt chuột không chính xác" — đo lại kỹ: picker (vùng bắt chuột, vô
    // hình) TRƯỚC ĐÂY phóng to ĐỀU cả 3 chiều quanh TÂM RIÊNG của chính nó (recenter-rồi-scale), hoàn
    // toàn ĐỘC LẬP với LENGTH_SCALE áp cho mũi tên NHÌN THẤY (kéo dài dọc 1 trục, neo tại gốc, không
    // recenter) — 2 cách scale khác hệ quy chiếu khiến vùng bắt KHÔNG còn khớp hình dạng mũi tên thật
    // nhìn thấy (mũi tên nhìn thấy dài hơn vùng bắt ở phần đầu mũi, lệch nhau ở phần gần gốc) — bấm đúng
    // chỗ NHÌN THẤY mũi tên có lúc trúng có lúc trượt tuỳ vị trí dọc theo chiều dài. Gộp lại làm ĐÚNG 1
    // công thức DUY NHẤT cho cả 2 (neo tại gốc, không recenter): kéo DÀI đúng theo trục đó (LENGTH_SCALE,
    // khớp 1:1 với mũi tên nhìn thấy) + làm DÀY 2 trục còn lại (PICKER_ENLARGE, để vẫn dễ bấm hơn mũi tên
    // mỏng) — vùng bắt giờ ôm sát đúng hình dạng/độ dài mũi tên thật từ gốc tới đầu mũi.
    const PICKER_ENLARGE = 1.8;
    const LENGTH_SCALE = 1.25;
    // SỬA (phản hồi thật user: "tại ngay đầu mũi tên trục Y rất khó bắt chuột" — đo lại: vùng bắt khớp
    // ĐÚNG hình dạng mũi tên nhìn thấy (sửa lần trước), nhưng ĐẦU mũi tên vốn là hình NÓN thon nhọn về 0
    // — ngay sát đỉnh nón, bán kính bắt chuột cũng thu về gần 0 theo đúng hình dạng đó, nên luôn khó bấm
    // trúng CHÍNH XÁC đỉnh dù đã khớp hình. Kéo DÀI RIÊNG phần picker (không đụng tới hình nhìn thấy) xa
    // hơn hẳn 1 đoạn nữa qua khỏi đỉnh nón — phần "dư" này KHÔNG hiện ra mắt nhưng vẫn bắt được chuột,
    // coi như đệm thêm dung sai ngay sau đầu mũi tên, không cần bấm trúng tuyệt đối từng pixel đỉnh nón.
    const PICKER_LENGTH_SCALE = LENGTH_SCALE * 1.4;
    for (const child of innerGizmo.picker.translate.children) {
      const mesh = child as THREE.Mesh;
      if (mesh.name !== "X" && mesh.name !== "Y" && mesh.name !== "Z") continue;
      if (!mesh.geometry) continue;
      if (mesh.name === "X") mesh.geometry.scale(PICKER_LENGTH_SCALE, PICKER_ENLARGE, PICKER_ENLARGE);
      else if (mesh.name === "Y") mesh.geometry.scale(PICKER_ENLARGE, PICKER_LENGTH_SCALE, PICKER_ENLARGE);
      else mesh.geometry.scale(PICKER_ENLARGE, PICKER_ENLARGE, PICKER_LENGTH_SCALE);
    }
    for (const child of innerGizmo.gizmo.translate.children) {
      const mesh = child as THREE.Mesh;
      if (!mesh.geometry) continue;
      if (mesh.name === "X") mesh.geometry.scale(LENGTH_SCALE, 1, 1);
      else if (mesh.name === "Y") mesh.geometry.scale(1, LENGTH_SCALE, 1);
      else if (mesh.name === "Z") mesh.geometry.scale(1, 1, LENGTH_SCALE);
    }
    // SỬA (phản hồi thật user: "khi nhấn chuột chọn trục nào thì các trục khác biến mất" — đo thực tế
    // bằng ảnh chụp lúc đang kéo: không phải trục bị ẨN (visible/opacity vẫn true/1 cả lúc kéo), mà là
    // đường path (vẽ SAU, renderOrder 9/10, depthTest:false) VẼ ĐÈ LÊN mũi tên gizmo (renderOrder mặc
    // định 0, cũng depthTest:false) mỗi khi đường path dịch chuyển ngang qua đúng vùng tay cầm lúc kéo —
    // depthTest:false bỏ qua z-buffer, ai vẽ SAU (renderOrder cao hơn) luôn đè màu lên ai vẽ TRƯỚC, không
    // liên quan khoảng cách camera thật. Gán renderOrder cao hơn hẳn mọi path visual (9/10) cho mũi tên +
    // vùng bắt chuột, để tay cầm luôn nổi trên cùng, không bao giờ bị đường path vẽ đè lên nữa.
    for (const child of innerGizmo.gizmo.translate.children) (child as THREE.Mesh).renderOrder = 997;
    for (const child of innerGizmo.picker.translate.children) (child as THREE.Mesh).renderOrder = 997;
  }
  function buildMoveMidHandles(): THREE.Group {
    const group = new THREE.Group();
    const axes: ("x" | "y" | "z")[] = ["x", "y", "z"];
    for (const axis of axes) {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.06, 0.06, 0.06),
        new THREE.MeshBasicMaterial({ color: MOVE_MID_COLORS[axis], depthTest: false })
      );
      mesh.renderOrder = 998;
      mesh.userData.axis = axis;
      group.add(mesh);
      // Hitbox vô hình lớn hơn hẳn khối nhìn thấy (0.06 quá nhỏ để raycast ổn định ở khoảng cách camera
      // thường dùng) — cùng kỹ thuật đã dùng cho khối scale cũ, chỉ dùng để bắt chuột, không ảnh hưởng
      // hình ảnh (khối nhìn thấy ở trên vẫn giữ nguyên kích thước nhỏ).
      // SỬA (phản hồi thật user: "cho khoảng cách bỏ chọn ngắn hơn tý nữa" — giảm 0.28 -> 0.2.
      // SỬA LẦN 2 (phản hồi thật user: "ngắn hơn nữa" — giảm tiếp 0.2 -> 0.14, vẫn hơn gấp đôi khối nhìn
      // thấy (0.06) để còn dễ bắt.
      const hitbox = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.14), new THREE.MeshBasicMaterial({ visible: false }));
      hitbox.userData.axis = axis;
      group.add(hitbox);
    }
    // SỬA (phản hồi thật user: "bỏ vòng tròn trắng tại tâm đi" — bỏ hẳn vòng tròn billboard từng thêm ở
    // tâm, không còn khớp ý user nữa) — không tạo centerRing nữa, chỉ còn 3 ô vuông mid-shaft.
    return group;
  }
  // Raycast riêng cho 3 ô vuông mid-shaft (+ hitbox vô hình của chúng) — dùng để kéo to/nhỏ (scale), y hệt
  // pattern hitbox cũ (pickMannequinAt dùng mountRef/cameraRef/raycasterRef chung).
  function pickMoveMidHandleAt(clientX: number, clientY: number): "x" | "y" | "z" | null {
    const mount = mountRef.current;
    const camera = cameraRef.current;
    const handles = moveMidHandlesRef.current;
    if (!mount || !camera || !handles || !handles.visible) return null;
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(mouse, camera);
    const hits = raycasterRef.current.intersectObjects(handles.children, false);
    if (hits.length === 0) return null;
    return (hits[0].object.userData.axis as "x" | "y" | "z") ?? null;
  }
  function updateMoveMidHandleHover(axis: "x" | "y" | "z" | null) {
    const handles = moveMidHandlesRef.current;
    if (!handles) return;
    for (const child of handles.children) {
      const a = child.userData.axis as "x" | "y" | "z";
      const mat = (child as THREE.Mesh).material as THREE.MeshBasicMaterial;
      if (mat.visible === false) continue; // hitbox vô hình, không cần tô màu
      mat.color.setHex(a === axis ? MOVE_MID_HOVER_COLOR : MOVE_MID_COLORS[a]);
    }
  }
  function beginScaleDrag(axis: "x" | "y" | "z", clientX: number) {
    const group = attachedGroupRef.current;
    scaleDragRef.current = {
      dragging: true,
      axis,
      startX: clientX,
      startScale: group ? group.scale[axis] : 1,
    };
  }
  // Kéo ô vuông trục nào thì co giãn ĐÚNG trục đó — KHÔNG khoá tỉ lệ theo 2 trục kia (độc lập với ô khoá
  // 🔒 ở panel Transform, nơi chỉnh qua gõ số). Đọc/ghi trực tiếp group.scale để thấy hiệu ứng NGAY trong
  // lúc kéo (giống hệt cách applyRingDrag đọc/ghi group.rotation trực tiếp), rồi báo ngược lên component
  // cha qua onCharacterScale để lưu lại.
  function applyScaleDrag(clientX: number) {
    const group = attachedGroupRef.current;
    const url = attachedCharacterUrlRef.current;
    if (!group || !url) return;
    const { axis, startX, startScale } = scaleDragRef.current;
    const dx = clientX - startX;
    const newScale = Math.max(0.05, startScale + dx * 0.01);
    group.scale[axis] = newScale;
    reportTransform(group, url);
    onCharacterScale?.(url, { x: group.scale.x, y: group.scale.y, z: group.scale.z });
  }
  // SỬA (phản hồi thật user: "hình khối cùng bên mũi tên không ổn, trả lại hình khối kéo to nhỏ sang phía
  // đối diện đi" — đổi hướng từ DƯƠNG (cùng phía mũi tên) về lại ÂM (phía đối diện mũi tên, như thiết kế
  // gốc trước khi gộp vào mid-shaft) — chỉ đổi HƯỚNG đặt vị trí, vẫn LÀ 3 ô vuông này (không tách group
  // riêng lại), giữ nguyên toàn bộ phần bắt chuột/kéo scale đã nối dây.
  function updateMoveMidHandlesFollow() {
    const handles = moveMidHandlesRef.current;
    const handle = gizmoHandleRef.current;
    if (!handles || !handle) return;
    const dirs: Record<"x" | "y" | "z", THREE.Vector3> = {
      x: new THREE.Vector3(-1, 0, 0),
      y: new THREE.Vector3(0, -1, 0),
      z: new THREE.Vector3(0, 0, -1),
    };
    for (const child of handles.children) {
      const axis = child.userData.axis as "x" | "y" | "z";
      child.position.copy(handle.position).addScaledVector(dirs[axis], MOVE_MID_DIST);
    }
  }
  // SỬA (phản hồi thật user: "bên path cũng có chức năng kéo to nhỏ") — y hệt updateMoveMidHandlesFollow
  // ở trên nhưng bám theo pathMoveDummyRef (tâm path) thay vì gizmoHandleRef (gốc nhân vật).
  function updatePathMoveMidHandlesFollow() {
    const handles = pathMoveMidHandlesRef.current;
    const dummy = pathMoveDummyRef.current;
    if (!handles || !dummy) return;
    const dirs: Record<"x" | "y" | "z", THREE.Vector3> = {
      x: new THREE.Vector3(-1, 0, 0),
      y: new THREE.Vector3(0, -1, 0),
      z: new THREE.Vector3(0, 0, -1),
    };
    for (const child of handles.children) {
      const axis = child.userData.axis as "x" | "y" | "z";
      child.position.copy(dummy.position).addScaledVector(dirs[axis], MOVE_MID_DIST);
    }
    // SỬA (giống bug đã gặp nhiều lần với path: raycast tưởng vật ở vị trí CŨ vì matrixWorld chưa cập
    // nhật — xem pickPathPointAt/selectWholePath) — hàm này được gọi TRỰC TIẾP (không qua vòng lặp render
    // mỗi khung hình) ngay lúc chọn path/lúc kéo, nên PHẢI ép cập nhật matrixWorld ngay tại đây, nếu
    // không raycast của pickPathMoveMidHandleAt sẽ luôn trượt (tưởng ô vuông còn ở vị trí cục bộ gốc).
    handles.updateMatrixWorld(true);
  }
  // Raycast riêng cho 3 ô vuông mid-shaft CỦA PATH — y hệt pickMoveMidHandleAt nhưng đọc pathMoveMidHandlesRef.
  function pickPathMoveMidHandleAt(clientX: number, clientY: number): "x" | "y" | "z" | null {
    const mount = mountRef.current;
    const camera = cameraRef.current;
    const handles = pathMoveMidHandlesRef.current;
    if (!mount || !camera || !handles || !handles.visible) return null;
    const rect = mount.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(mouse, camera);
    const hits = raycasterRef.current.intersectObjects(handles.children, false);
    if (hits.length === 0) return null;
    return (hits[0].object.userData.axis as "x" | "y" | "z") ?? null;
  }
  // Bắt đầu kéo co/giãn CẢ path quanh tâm (centroid LÚC BẮT ĐẦU kéo, không đổi trong suốt lượt kéo) theo
  // 1 trục — chụp lại (snapshot) toàn bộ điểm gốc để tính lại từ đầu mỗi bước kéo (giống hệt group.scale
  // tuyệt đối của applyScaleDrag, không cộng dồn dần để tránh lệch số qua nhiều khung hình).
  function beginPathScaleDrag(axis: "x" | "y" | "z", clientX: number) {
    const id = selectedPathIdRef.current;
    const path = id ? pathsRef.current.get(id) : undefined;
    if (!id || !path) return;
    const scaleKey = axis === "x" ? "scaleX" : axis === "y" ? "scaleY" : "scaleZ";
    const targetGroup = path.targetUrl ? (findCharacterGroupByUrl(path.targetUrl) ?? findCameraGroup(path.targetUrl) ?? null) : null;
    pathScaleDragRef.current = {
      dragging: true,
      pathId: id,
      axis,
      startX: clientX,
      centroid: pathCentroid(id),
      snapshotPoints: path.points.map((p) => p.clone()),
      // SỬA (panel Transform) — lưu lại scale LŨY KẾ của ĐÚNG trục này TRƯỚC lượt kéo này, để tính ra scale
      // lũy kế MỚI = cũ × scaleFactor lượt kéo này (không phải ghi đè thẳng scaleFactor, vì snapshotPoints
      // đã phản ánh sẵn mọi lượt scale TRƯỚC đó rồi — xem ghi chú đầy đủ ở khai báo PathState.transform).
      startScale: path.transform[scaleKey],
      targetGroup,
      targetSnapshot: targetGroup ? targetGroup.position.clone() : null,
    };
  }
  function applyPathScaleDrag(clientX: number) {
    const drag = pathScaleDragRef.current;
    if (!drag.dragging) return;
    const path = pathsRef.current.get(drag.pathId);
    if (!path) return;
    const dx = clientX - drag.startX;
    const scaleFactor = Math.max(0.05, 1 + dx * 0.01);
    const c = drag.centroid;
    path.points = drag.snapshotPoints.map((p) => {
      const np = p.clone();
      np[drag.axis] = c[drag.axis] + (p[drag.axis] - c[drag.axis]) * scaleFactor;
      return np;
    });
    const scaleKey = drag.axis === "x" ? "scaleX" : drag.axis === "y" ? "scaleY" : "scaleZ";
    path.transform[scaleKey] = drag.startScale * scaleFactor;
    rebuildPathVisual(drag.pathId);
    reportPathTransform(drag.pathId);
    // SỬA (phản hồi thật user: path đã gắn nhân vật/camera làm đích mà co giãn path thì nhân vật đứng yên,
    // lệch hẳn khỏi path mới) — áp ĐÚNG công thức co giãn quanh centroid (giống path.points ở trên) lên vị
    // trí group thật NGAY (rẻ, chỉ Three.js). SỬA TIẾP (phản hồi thật user: objectChange/mousemove bắn rất
    // nhiều lần trong 1 lượt kéo chuột thật) — KHÔNG gọi onCharacterWorldXZ/onCharacterMove (setState cha,
    // kích hoạt effect nặng "Dựng lại mannequin") ở đây nữa — dời xuống đúng 1 lần lúc buông chuột (xem
    // handlePointerUp), cùng pattern "commit on release" đã áp dụng cho pathMoveControls/pathPointControls.
    if (drag.targetGroup && drag.targetSnapshot) {
      const p = drag.targetSnapshot;
      const next = p.clone();
      next[drag.axis] = c[drag.axis] + (p[drag.axis] - c[drag.axis]) * scaleFactor;
      drag.targetGroup.position.copy(next);
      if (attachedGroupRef.current === drag.targetGroup) attachTranslateHandle(drag.targetGroup);
    }
  }
  // SỬA (phản hồi thật user: "tách cho khối cầu ra 1 camera riêng biệt" — khối cầu giờ sống trong mini-
  // scene RIÊNG, rings luôn đứng yên tại gốc (0,0,0) của mini-scene đó, không còn cần đặt vị trí/hướng
  // theo nhân vật nữa — xem effect "ring gizmo" (gizmoRingWrapRef) tự lo phần hiện/ẩn + đặt vị trí khung
  // canvas nhỏ (CSS) đúng chỗ hông nhân vật mỗi khung hình) — showRotateRingsFor/hideRotateRings giờ chỉ
  // còn bật/tắt attachedGroupRef (effect kia tự đọc ref này để quyết định hiện/ẩn).
  function showRotateRingsFor() {
    // không còn việc gì phải làm ở đây nữa — giữ lại hàm rỗng để các chỗ gọi cũ không phải sửa thêm.
  }
  function hideRotateRings() {
    // tương tự — effect "ring gizmo" tự ẩn khi attachedGroupRef.current === null.
  }
  // SỬA (phản hồi thật user: "mũi tên này hiện ngay cùng nhân vật chỉ cần chỏ chuột vào di chuyển thôi
  // không cần qua nút xoay nữa") — chọn 1 nhân vật giờ hiện LUÔN đủ 4 tay cầm cùng lúc (dịch chuyển ngang
  // hông + xoay đứng dưới chân + ngả trước/sau + nghiêng trái/phải, 2 cái sau cũng ngang hông), không
  // cần bấm nút chuyển chế độ nào nữa.
  // SỬA (phản hồi thật user: "bỏ nút Di chuyển/Xoay, hiện luôn cả 2" — không còn khái niệm mode nữa, chọn
  // 1 nhân vật là gắn + hiện LUÔN cả tay cầm dịch chuyển lẫn vòng xoay cùng lúc; việc ẩn bớt bên này/bên
  // kia khi hover chuyển hẳn sang syncGizmoVisibility() (chạy mỗi khung hình), không còn xử lý ở đây nữa.
  function attachGizmos(group: THREE.Group) {
    const tc = transformControlsRef.current;
    attachTranslateHandle(group);
    if (tc) {
      tc.getHelper().visible = true;
      tc.enabled = true;
    }
  }
  function selectCharacter(group: THREE.Group) {
    // SỬA (phản hồi thật user: "kiểm tra sao lại có 2 tay kéo" — lỗi thật phát hiện: logic "chọn nhân vật
    // thì tự bỏ chọn path" trước đây CHỈ thêm ở handlePointerDown (lúc bấm trực tiếp trong khung 3D), còn
    // mọi nơi khác gọi THẲNG selectCharacter() — ví dụ setCameraView() tự động chọn camera VỪA THÊM qua
    // preset ở sidebar (xem cuối hàm đó) — đều đi TẮT qua hẳn logic đó, path đang chọn (tay kéo di chuyển
    // cả khối) không hề bị gỡ, cộng thêm tay kéo riêng của vật thể MỚI chọn = 2 tay kéo cùng hiện. Chuyển
    // hẳn logic bỏ-chọn-path vào NGAY TRONG HÀM NÀY (nguồn DUY NHẤT mọi nơi chọn nhân vật/camera đều đi
    // qua), áp dụng cho MỌI con đường gọi tới, không chỉ click chuột.
    if (selectedPathIdRef.current) deselectWholePath();
    // SỬA (phản hồi thật user: gizmo tắt khi vừa chọn 1 động tác, bấm LẠI đúng nhân vật đang chọn mới hiện
    // lại gizmo + bảng nổi) — chỉ RESET 2 cờ này về mặc định (gizmo hiện bình thường, bảng nổi đóng) khi
    // đây là 1 LƯỢT CHỌN MỚI (group khác hẳn group đang gắn trước đó) — bấm LẠI đúng nhân vật đang chọn
    // (group === attachedGroupRef.current, gọi TỪ handlePointerDown) phải giữ nguyên để nhánh xử lý riêng ở
    // đó (sau lời gọi selectCharacter này) tự quyết định bật panel nổi, không bị hàm này ghi đè mất.
    const isFreshSelection = attachedGroupRef.current !== group;
    if (isFreshSelection) {
      gizmoSuppressedRef.current = false;
      motionPanelOpenRef.current = false;
    }
    attachedGroupRef.current = group;
    attachedCharacterUrlRef.current = (group.userData.characterUrl as string) ?? null;
    attachGizmos(group);
    showRotateRingsFor();
    // SỬA (phản hồi thật user, vật thể camera giờ dùng CHUNG hệ thống bấm-chọn này — xem isCameraObject)
    // — camera KHÔNG báo onCharacterSelect (panel nhân vật không phải chỗ của camera, sẽ hiện SAI), thay
    // vào đó báo onCameraSelect + reportCameraTransform riêng (panel camera đầy đủ, xem CameraTransformInfo).
    if (attachedCharacterUrlRef.current && group.userData.isCameraObject === true) {
      onCameraSelect?.(attachedCharacterUrlRef.current);
      reportCameraTransform(group);
    } else if (attachedCharacterUrlRef.current) {
      onCharacterSelect?.(attachedCharacterUrlRef.current);
      reportTransform(group, attachedCharacterUrlRef.current);
    }
    forceRerender((n) => n + 1);
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu Mixamo/Blender: "khi nhấp chuột trái vào nhân vật cho mũi tên
  // vector để di chuyển" — trước đây phải bấm nút "Di chuyển" bật chế độ riêng rồi mới bấm trúng nhân vật
  // mới gắn được tay cầm XYZ, mặc định chỉ kéo-xoay-tại-chỗ thô sơ) — bỏ hẳn khái niệm "chế độ Di chuyển"
  // lẫn kiểu kéo-xoay-tại-chỗ cũ (dragRef/draggedMannequinRef, đã xoá) — giờ bấm TRÚNG bất kỳ nhân vật nào
  // LUÔN gắn ngay tay cầm (xem selectCharacter), không cần bật chế độ gì trước. Bấm chỗ TRỐNG: nếu đang
  // có nhân vật được chọn thì BỎ CHỌN trước, rồi xoay góc nhìn như cũ.
  // SỬA (phản hồi thật user: "tách cho khối cầu ra 1 camera riêng biệt" — việc BẮT ĐẦU kéo 1 vòng xoay giờ
  // do canvas MINI riêng (gizmoRingMountRef) phát hiện qua pickGizmoRingAt, không còn chạy trong
  // handlePointerDown của khung 3D lớn nữa) — tách riêng thành hàm dùng chung beginRingDrag, gọi từ
  // pointerdown của canvas mini (xem effect "ring gizmo" bên dưới).
  // SỬA (phản hồi thật user: "bán kính này không tiếp xúc với đường tròn" — bản trước dùng 1 ĐỘ DÀI CỐ
  // ĐỊNH áng chừng (mountRect.width×0.42) cho MỌI góc, nhưng vòng xoay chiếu lên màn hình qua camera phối
  // cảnh (perspective) ra hình ELLIPSE, không phải hình tròn đều — mỗi góc có bán kính hiển thị THỰC TẾ
  // khác nhau, độ dài cố định chỉ trùng đúng vòng ở 1-2 góc may mắn, còn lại hụt vào trong hoặc vọt ra
  // ngoài đường tròn thật) — đổi hẳn sang DÒ ĐIỂM THẬT trên đường cong của đúng vòng đang kéo: lấy mẫu
  // nhiều điểm quanh vòng (0..2π, cùng công thức local point × ring.matrixWorld × project(camera) đã dùng
  // ở distanceScreenToRingCurve), tìm điểm có GÓC màn hình (từ tâm) gần khớp nhất với góc chuột hiện tại —
  // điểm trả về LUÔN nằm đúng trên đường cong thấy được, bất kể hình ellipse méo thế nào theo trục/góc.
  function projectRingEdgeAtScreenAngle(
    axis: "x" | "y" | "z",
    targetAngle: number,
    centerX: number,
    centerY: number
  ): { x: number; y: number } | null {
    const camera = gizmoRingCameraRef.current;
    const mount = gizmoRingMountRef.current;
    const ring = axis === "x" ? pitchRingRef.current : axis === "y" ? rotateRingRef.current : rollRingRef.current;
    if (!camera || !mount || !ring) return null;
    const rect = mount.getBoundingClientRect();
    const radius = ring.userData.radius as number;
    const SAMPLES = 72;
    const local = new THREE.Vector3();
    const world = new THREE.Vector3();
    let best: { x: number; y: number } | null = null;
    let bestDiff = Infinity;
    for (let i = 0; i < SAMPLES; i++) {
      const t = (i / SAMPLES) * Math.PI * 2;
      local.set(Math.cos(t) * radius, 0, Math.sin(t) * radius);
      world.copy(local).applyMatrix4(ring.matrixWorld).project(camera);
      if (world.z < -1 || world.z > 1) continue;
      const px = ((world.x + 1) / 2) * rect.width + rect.left;
      const py = ((1 - world.y) / 2) * rect.height + rect.top;
      const angle = Math.atan2(py - centerY, px - centerX);
      let diff = Math.abs(angle - targetAngle);
      if (diff > Math.PI) diff = Math.PI * 2 - diff;
      if (diff < bestDiff) {
        bestDiff = diff;
        best = { x: px, y: py };
      }
    }
    return best;
  }
  // Ẩn/hiện + cập nhật overlay đường bán kính nét đứt (xem ringDragLineRef/ringDragSvgRef/ringDragLabelRef)
  // — gọi mỗi lần bắt đầu/di chuyển kéo ring, ẩn hẳn khi ngừng kéo (visible=false từ nơi gọi).
  function updateRingDragVisual(clientX: number, clientY: number, deltaDeg: number, visible: boolean) {
    const svg = ringDragSvgRef.current;
    const line = ringDragLineRef.current;
    const label = ringDragLabelRef.current;
    const wrap = wheelMountRef.current;
    if (!svg || !line || !label || !wrap) return;
    if (!visible) {
      svg.style.display = "none";
      label.style.display = "none";
      return;
    }
    const { centerX, centerY } = ringDragRef.current;
    const wrapRect = wrap.getBoundingClientRect();
    const x1 = centerX - wrapRect.left;
    const y1 = centerY - wrapRect.top;
    const angle = Math.atan2(clientY - centerY, clientX - centerX);
    const edge = projectRingEdgeAtScreenAngle(ringDragRef.current.axis, angle, centerX, centerY);
    // Không dò được điểm nào (hiếm, chỉ khi camera/ring chưa dựng xong) — rơi về độ dài áng chừng cũ thay
    // vì ẩn hẳn đường kẻ.
    const mountRect = gizmoRingMountRef.current?.getBoundingClientRect();
    const fallbackRadiusPx = mountRect ? mountRect.width * 0.42 : 90;
    const x2 = edge ? edge.x - wrapRect.left : x1 + Math.cos(angle) * fallbackRadiusPx;
    const y2 = edge ? edge.y - wrapRect.top : y1 + Math.sin(angle) * fallbackRadiusPx;
    svg.style.display = "block";
    for (const l of [line, ringDragLineShadowRef.current]) {
      if (!l) continue;
      l.setAttribute("x1", String(x1));
      l.setAttribute("y1", String(y1));
      l.setAttribute("x2", String(x2));
      l.setAttribute("y2", String(y2));
    }
    label.style.display = "block";
    label.style.left = `${x2 + 12}px`;
    label.style.top = `${y2 + 12}px`;
    label.textContent = `${deltaDeg.toFixed(1)}°`;
  }
  function beginRingDrag(axis: "x" | "y" | "z", clientX: number, clientY: number) {
    updateRingHover(axis); // giữ đúng vòng đang kéo tô vàng + 2 vòng kia ẩn suốt quá trình kéo
    const group = attachedGroupRef.current;
    const hipOffsetY = (group?.userData.hipOffsetY as number) ?? 0;
    // pivotWorld = toạ độ hông THẬT ngay lúc bắt đầu kéo (world, không phải local) — xem ghi chú ở khai
    // báo ringDragRef.
    const pivotWorld = group
      ? new THREE.Vector3(0, hipOffsetY, 0).applyEuler(group.rotation).add(group.position)
      : new THREE.Vector3();
    const mountRect = gizmoRingMountRef.current?.getBoundingClientRect();
    const centerX = mountRect ? mountRect.left + mountRect.width / 2 : clientX;
    const centerY = mountRect ? mountRect.top + mountRect.height / 2 : clientY;
    const startAngle = Math.atan2(clientY - centerY, clientX - centerX);
    ringDragRef.current = {
      dragging: true,
      axis,
      startRotation: group ? group.rotation[axis] : 0,
      pivotWorld,
      centerX,
      centerY,
      startAngle,
    };
    // SỬA (phản hồi thật user: "làm thêm nút gộp nhân vật... muốn gộp 2 nhân vật lại với nhau" — xoay CÙNG
    // NHAU như 1 khối) — CHỈ áp dụng cho trục Y (xoay cả người tại chỗ, trường hợp dùng nhiều nhất) — chụp
    // lại vị trí X/Z + góc xoay Y hiện tại của MỌI nhân vật khác cùng nhóm, dùng làm gốc để tính lại vị trí
    // mỗi khung kéo trong applyRingDrag (xoay quanh pivotWorld — pivot CHUNG, không đổi suốt lượt kéo này).
    // SỬA (phản hồi thật user: "gộp nhân vật" giờ cho gộp CẢ camera) — dùng getGroupId/getGroupMemberIds
    // (gộp cả characters[].groupId lẫn camera userData.groupId) thay vì chỉ lọc mảng characters như trước,
    // và resolve từng id qua findCharacterGroupByUrl ?? findCameraGroup để chụp đúng group của camera nữa.
    const myUrl = attachedCharacterUrlRef.current;
    const myGroupId = myUrl ? getGroupId(myUrl) : undefined;
    if (axis === "y" && myGroupId && myUrl) {
      ringDragGroupRef.current = getGroupMemberIds(myGroupId, myUrl)
        .map((id) => {
          const og = findCharacterGroupByUrl(id) ?? findCameraGroup(id);
          return og ? { url: id, startX: og.position.x, startZ: og.position.z, startRotY: og.rotation.y } : null;
        })
        .filter((v): v is { url: string; startX: number; startZ: number; startRotY: number } => v !== null);
    } else {
      ringDragGroupRef.current = [];
    }
    updateRingDragVisual(clientX, clientY, 0, true);
  }
  // SỬA (cùng lý do trên) — phần ÁP DỤNG góc xoay mỗi lần chuột di chuyển trong lúc đang kéo cũng tách
  // riêng thành hàm dùng chung applyRingDrag, gọi từ pointermove của canvas mini — logic tính toán giữ
  // NGUYÊN 100% như cũ (công thức pivot hông cho X/Z, v.v.), chỉ đổi phần tính GÓC xoay (xem ghi chú ở
  // khai báo ringDragRef) + chỗ gọi.
  function applyRingDrag(clientX: number, clientY: number) {
    const group = attachedGroupRef.current;
    const url = attachedCharacterUrlRef.current;
    if (!group) return;
    const { axis, startRotation, pivotWorld, centerX, centerY, startAngle } = ringDragRef.current;
    const currentAngle = Math.atan2(clientY - centerY, clientX - centerX);
    let delta = currentAngle - startAngle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    group.rotation[axis] = startRotation + delta;
    updateRingDragVisual(clientX, clientY, (delta * 180) / Math.PI, true);
    // SỬA (phản hồi thật user: "khi xoay nằm ngửa và nằm nghiêng lấy gốc vector làm tâm" — trục X/Z
    // phải NGẢ QUANH ĐÚNG ĐIỂM HÔNG cố định (pivotWorld, chốt lúc bắt đầu kéo — xem beginRingDrag), không
    // phải quay quanh gốc group (luôn ở chân, y=0 cục bộ). Công thức xoay quanh 1 điểm KHÁC gốc object:
    // giữ nguyên hướng xoay mới, rồi dịch lại group.position sao cho đúng điểm hông đó (quy đổi theo
    // hướng xoay MỚI) trùng khớp lại pivotWorld.
    // SỬA LẦN 2 (phản hồi thật user: "xoay trục Y mình thay đổi là lấy tâm của vật làm gốc bất kể xoay
    // chiều nào" — bản trước CHỈ áp công thức pivot này cho X/Z, trục Y bị loại trừ vì hip nằm ĐÚNG trên
    // trục Y cục bộ (x=0,z=0) nên applyEuler CHỈ-riêng-Y không đổi gì — tưởng là no-op, nhưng SAI khi
    // nhân vật đã có sẵn độ nghiêng X/Z từ trước (applyEuler dùng CẢ 3 trục group.rotation cùng lúc, đổi Y
    // trong lúc X/Z khác 0 THỰC SỰ làm điểm hông dịch chuyển trong không gian thế giới) — nhân vật xoay Y
    // lúc đang nghiêng sẽ bị "trôi" lệch khỏi tâm thay vì xoay tại chỗ. Bỏ hẳn điều kiện loại trừ, áp dụng
    // ĐỒNG NHẤT công thức pivot cho cả 3 trục X/Y/Z — không còn phân biệt theo trục nữa.
    const hipOffsetY = (group.userData.hipOffsetY as number) ?? 0;
    const rotatedHip = new THREE.Vector3(0, hipOffsetY, 0).applyEuler(group.rotation);
    group.position.set(pivotWorld.x - rotatedHip.x, pivotWorld.y - rotatedHip.y, pivotWorld.z - rotatedHip.z);
    // SỬA (phản hồi thật user, gửi ảnh chụp: "vẫn còn khi xoay" — gọi thẳng attachTranslateHandle ở đây
    // trước đó LUÔN tự attach() + hiện lại tay cầm dịch chuyển mỗi khung kéo ring, bất kể đang ở chế độ
    // "Xoay" hay không. SỬA LẦN 2 (bỏ hẳn khái niệm mode) — chỉ cần giữ VỊ TRÍ tay cầm đồng bộ theo group
    // trong lúc kéo (axis x/z đổi cả group.position do công thức pivot ở trên); việc ẨN tay cầm lúc đang
    // hover/kéo 1 cung vòng xoay đã do syncGizmoVisibility() (chạy mỗi khung hình, đọc hoveredRingAxisRef)
    // tự lo, không cần ép ẩn/hiện thủ công ở đây nữa.
    attachTranslateHandle(group);
    if (!url) return;
    if (axis === "x") onCharacterRotateX?.(url, group.rotation.x);
    else if (axis === "z") onCharacterRotateZ?.(url, group.rotation.z);
    else onCharacterRotate?.(url, group.rotation.y);
    reportTransform(group, url);
    // SỬA (áp dụng công thức pivot cho CẢ 3 trục rồi — group.position có thể đổi dù đang kéo trục nào,
    // không riêng x/z nữa) — phải lưu lại vị trí mới, không chỉ góc xoay, nếu không nhân vật sẽ "giật" về
    // vị trí cũ ngay lần dựng lại mannequin tiếp theo, vì lib đọc lại ch.elevationY/x/y cũ.
    onCharacterElevate?.(url, group.position.y);
    if (onCharacterMove) {
      const nx = Math.min(1, Math.max(0, group.position.x / 5 + 0.5));
      const depth = Math.min(5, Math.max(0, -group.position.z));
      const ny = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
      onCharacterMove(url, { x: nx, y: ny });
    }
    // SỬA (gộp nhân vật) — xoay quanh pivotWorld (CHUNG, không đổi suốt lượt kéo — xem beginRingDrag) từng
    // nhân vật khác cùng nhóm đã chụp sẵn, bằng ĐÚNG góc delta vừa xoay cho người đang kéo — công thức xoay
    // điểm (x,z) quanh 1 tâm theo ma trận Ry(delta) chuẩn của three.js (khớp chiều quay group.rotation.y).
    if (axis === "y" && ringDragGroupRef.current.length > 0) {
      const pivotX = pivotWorld.x;
      const pivotZ = pivotWorld.z;
      const cos = Math.cos(delta);
      const sin = Math.sin(delta);
      for (const snap of ringDragGroupRef.current) {
        // SỬA (gộp camera) — snap.url giờ có thể là camera id (xem beginRingDrag) nên resolve cả 2 nguồn.
        const og = findCharacterGroupByUrl(snap.url) ?? findCameraGroup(snap.url);
        if (!og) continue;
        const relX = snap.startX - pivotX;
        const relZ = snap.startZ - pivotZ;
        const newX = pivotX + (relX * cos + relZ * sin);
        const newZ = pivotZ + (-relX * sin + relZ * cos);
        og.position.x = newX;
        og.position.z = newZ;
        og.rotation.y = snap.startRotY + delta;
        onCharacterElevate?.(snap.url, og.position.y);
        onCharacterRotate?.(snap.url, og.rotation.y);
        if (onCharacterMove) {
          const nx2 = Math.min(1, Math.max(0, newX / 5 + 0.5));
          const depth2 = Math.min(5, Math.max(0, -newZ));
          const ny2 = depthToY2DResolved(depth2, groundCalibRef.current, horizonYRef.current, 5);
          onCharacterMove(snap.url, { x: nx2, y: ny2 });
        }
      }
    }
  }
  function handlePointerDown(e: React.PointerEvent) {
    // SỬA (phản hồi thật user: "kéo tay nhân vật tới 1 toạ độ, cánh tay tự uốn theo") — kiểm tra TRƯỚC
    // TIÊN HẾT: đang ở chế độ "chỉnh dáng tay" (2 quả cầu tay cầm đang hiện cho ĐÚNG 1 nhân vật) thì bấm
    // TRÚNG 1 quả cầu luôn ưu tiên tuyệt đối (bắt đầu kéo IK).
    // SỬA (phản hồi thật user: "yêu cầu chỉ khi thoát chế độ motion thì các chế độ khác mới có tác dụng" —
    // đảo ngược quyết định CŨ: trước đây bấm TRƯỢT (không trúng quả cầu IK) vẫn rơi xuống chọn được nhân
    // vật/vật thể KHÁC — giờ chặn hẳn việc CHỌN vật khác, phải thoát Motions trước mới chọn được.
    // SỬA LẦN 2 (phản hồi thật user ngay sau đó: "ở chế độ motions nhấn chuột phải và trái chức năng xoay
    // và di chuyển 3D vẫn được" — bản trên lỡ return CẢ xoay/kéo lưới 3D luôn, quá tay) — KHÔNG return ở
    // đây nữa, để rơi xuống bình thường (chuột phải pan ở nhánh ngay dưới, chuột trái orbit ở cuối hàm vẫn
    // chạy y hệt lúc chưa vào Motions) — cờ poseEditCharacterUrlRef được ĐỌC LẠI ở đúng điểm "chọn vật thể"
    // cuối hàm (xem directHitObject) để chặn RIÊNG việc gán lựa chọn, không chặn nhầm điều hướng camera.
    if (poseEditCharacterUrlRef.current) {
      const ikHit = pickIKHandleAt(e.clientX, e.clientY);
      if (ikHit) {
        (e.target as Element).setPointerCapture(e.pointerId);
        beginIKHandDrag(ikHit.characterUrl, ikHit.limb, ikHit.side, ikHit.part);
        return;
      }
    }
    // SỬA (phản hồi thật user, panel "Apply to / Select from viewport" kiểu topview.ai — "hãy làm 2 cái
    // này") — kiểm tra TRƯỚC CẢ path mode: đang chờ "Select from viewport" (vừa bấm nút ở panel phải) thì
    // cú bấm NÀY, bất kể đang ở đâu/trạng thái gì, luôn là "chọn nhân vật trúng (nếu có) làm đích path" —
    // tắt cờ chờ ngay sau đó dù trúng hay trượt (bấm hụt = huỷ, không giữ chờ mãi).
    if (pathTargetPickModeRef.current) {
      pathTargetPickModeRef.current = false;
      const pendingPathId = pathTargetPickPendingIdRef.current;
      pathTargetPickPendingIdRef.current = null;
      const hit = pickMannequinAt(e.clientX, e.clientY);
      if (pendingPathId && hit && hit.userData.isCameraObject !== true && hit.userData.characterUrl) {
        setPathTarget(pendingPathId, hit.userData.characterUrl as string);
      }
      return;
    }
    // SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select from viewport") — cùng
    // pattern pathTargetPickModeRef ngay trên, nhưng cho Look-at camera. Khác path: cho phép trúng CẢ
    // camera khác làm đích (không loại trừ isCameraObject), vì "nhắm camera A vào camera B" vẫn hợp lệ.
    if (cameraLookAtPickModeRef.current) {
      cameraLookAtPickModeRef.current = false;
      const pendingCameraId = cameraLookAtPickPendingIdRef.current;
      cameraLookAtPickPendingIdRef.current = null;
      const hit = pickMannequinAt(e.clientX, e.clientY);
      if (pendingCameraId && hit && hit.userData.characterUrl && hit.userData.characterUrl !== pendingCameraId) {
        setCameraLookAtTarget(pendingCameraId, hit.userData.characterUrl as string);
      }
      return;
    }
    // SỬA (phản hồi thật user: gửi video tham khảo topview.ai — "Place on object" kiểu ĐÚNG là bấm nút rồi
    // bấm TRÚNG 1 vật bất kỳ trong khung 3D, vật đang đặt TỰ DỊCH CHUYỂN hẳn sang đúng vị trí X/Z + mặt
    // trên của vật đích — cùng pattern pathTargetPickModeRef ngay trên, kiểm tra TRƯỚC MỌI nhánh khác, bấm
    // hụt (không trúng vật nào, hoặc trúng camera, hoặc trúng lại CHÍNH vật đang đặt) = huỷ, không làm gì.
    if (placeOnObjectPickPendingUrlRef.current) {
      const pendingUrl = placeOnObjectPickPendingUrlRef.current;
      placeOnObjectPickPendingUrlRef.current = null;
      setPlaceOnObjectPickUrl(null);
      const hit = pickMannequinAt(e.clientX, e.clientY);
      if (hit && hit.userData.isCameraObject !== true && hit.userData.characterUrl && hit.userData.characterUrl !== pendingUrl) {
        placeOnObjectAt(pendingUrl, hit.userData.characterUrl as string);
      }
      return;
    }
    // SỬA (phản hồi thật user: "chuột trái xoay còn chuột phải di chuyển lưới 3D có thể kéo cả 3D" — tách
    // hẳn 2 nút chuột: TRÁI luôn orbit (giữ nguyên, xem nhánh orbitDragRef cuối hàm), PHẢI giờ LUÔN pan
    // (kéo điểm ngắm theo mặt phẳng màn hình, xem applyPanDrag trong handlePointerMove) — bỏ qua MỌI hit
    // test nhân vật/ring/scale bên dưới con trỏ, đúng nghĩa "kéo cả lưới 3D" bất kể đang đè lên gì. Loại
    // trừ path mode (path mode đã có quy ước riêng cho chuột phải — nối thêm điểm, xem nhánh pathModeRef
    // ngay dưới) và lúc đang "đứng trong" 1 camera cụ thể (Enter camera view — chuột phải lúc đó vẫn theo
    // đúng luồng điều khiển riêng của camera đó, xem nhánh cameraViewActiveRef phía dưới).
    if (e.button === 2 && !pathModeRef.current && !cameraViewActiveRef.current) {
      (e.target as Element).setPointerCapture(e.pointerId);
      panDragRef.current = {
        dragging: true,
        startX: e.clientX,
        startY: e.clientY,
        startTarget: inspectTargetRef.current.clone(),
      };
      return;
    }
    // SỬA (phản hồi thật user: "nút path có chức năng vẽ trên lưới 3D") — kiểm tra path mode TRƯỚC TIÊN,
    // trước mọi logic chọn/kéo gizmo khác — đang bật path mode thì MỌI cú bấm trong khung đều là "thêm 1
    // điểm path", bỏ qua hẳn việc dò trúng nhân vật/ring/scale bên dưới (không có ý nghĩa gì khi đang vẽ
    // path, tránh bấm nhầm vừa thêm điểm vừa chọn/di chuyển nhân vật).
    if (pathModeRef.current) {
      const activeId = activePathIdRef.current;
      const activePath = activeId ? pathsRef.current.get(activeId) : undefined;
      // SỬA (phản hồi thật user: "chuột phải chỉ ở chế độ editing path để nối thêm điểm thôi, còn chế độ
      // vẽ path ban đầu vẫn là chuột trái" — pathEditIsNewDrawRef phân biệt rõ 2 trường hợp (xem
      // togglePathMode/enterEditPathSubmode): ĐANG vẽ path MỚI từ đầu (true) thì giữ NGUYÊN hành vi gốc —
      // chuột trái bấm chỗ trống thêm điểm; chỉ khi đang ở submode "Editing path" sửa 1 path ĐÃ LƯU có sẵn
      // (false) mới chuyển thêm điểm sang chuột phải, nhường chuột trái cho xoay góc nhìn (xem ghi chú
      // đầy đủ ở nhánh bên dưới).
      if (pathEditIsNewDrawRef.current) {
        const existingIdx = pickPathPointAt(e.clientX, e.clientY);
        if (existingIdx !== null) {
          beginEditPathPoint(existingIdx);
          return;
        }
        endEditPathPoint();
        const pt = pickGroundPointAt(e.clientX, e.clientY);
        if (pt && activeId && activePath) {
          activePath.points.push(pt);
          rebuildPathVisual(activeId);
        }
        return;
      }
      // SỬA (phản hồi thật user: "khi mình muốn nối thêm cho đoạn vừa vẽ, dùng chuột phải để nối thêm" —
      // tách hẳn 2 thao tác theo nút chuột: PHẢI luôn luôn thêm 1 điểm mới tại chỗ bấm (không cần biết có
      // trúng chấm có sẵn hay không — đó là việc riêng của chuột trái bên dưới); TRÁI giờ CHỈ dùng để
      // chọn/kéo chỉnh 1 chấm có sẵn, bấm trái vào chỗ trống không còn thêm điểm nữa mà cho XOAY GÓC NHÌN
      // (orbit) như bình thường — tránh vừa định xoay khung nhìn vừa vô tình vẽ thêm điểm không mong
      // muốn. Context menu chuột phải mặc định của trình duyệt đã bị chặn ở onContextMenu (xem JSX).
      if (e.button === 2) {
        const pt = pickGroundPointAt(e.clientX, e.clientY);
        if (pt && activeId && activePath) {
          activePath.points.push(pt);
          rebuildPathVisual(activeId);
        }
        return;
      }
      if (e.button !== 0) return;
      // SỬA (phản hồi thật user, gửi video mẫu topview.ai: "click an anchor, then drag the gizmo to move
      // it" — bấm TRÚNG 1 chấm có sẵn thì HIỆN tay cầm XYZ ngay tại đó (xem beginEditPathPoint), KHÔNG
      // kéo tự do theo mặt sàn nữa.
      const existingIdx = pickPathPointAt(e.clientX, e.clientY);
      if (existingIdx !== null) {
        beginEditPathPoint(existingIdx);
        return;
      }
      endEditPathPoint();
      if (cameraViewActiveRef.current) return;
      (e.target as Element).setPointerCapture(e.pointerId);
      orbitDragRef.current = {
        dragging: true,
        startX: e.clientX,
        startY: e.clientY,
        startAzimuth: inspectAzimuthRef.current,
        startPitch: inspectPitchRef.current,
      };
      return;
    }
    // SỬA (phản hồi thật user: "khi ta vẽ đường ta nhấn save thì đường đó được lưu lại, nếu ta muốn di
    // chuyển ta nhấp chuột vào bất cứ điểm nào trên đường vừa vẽ nó cũng sáng lên và tay cầm di chuyển
    // cũng hiện lên — lúc này ta có thể di chuyển; còn nếu muốn chỉnh sửa ta phải nhấn vào nút Editing
    // path phía trên, sau đó mới chỉnh sửa được bằng cách chọn vào các dấu chấm tròn") — path đã LƯU
    // (không còn ở editing) vẫn còn nằm trong scene (savePathMode không xoá hình vẽ): bấm trúng BẤT KỲ
    // đâu dọc đường (không chỉ đúng tâm 1 chấm — xem pickPathAnywhereAt) thì "chọn" cả path (sáng lên +
    // tay cầm di chuyển cả khối, xem selectWholePath) — KHÔNG tự mở submode chỉnh từng điểm nữa, phải qua
    // nút "Editing path" riêng (xem enterEditPathSubmode + banner JSX). Bấm hụt (ra ngoài path) lúc đang
    // chọn thì bỏ chọn, để thao tác khác (chọn nhân vật...) phía dưới xử lý tiếp bình thường.
    // SỬA (phản hồi thật user: "khi có cả path và vật thể, độ bắt chuột của path luôn cao hơn, chọn nhân
    // vật rất khó" — MỌI kiểu bắt chuột của path (mid-shaft scale, pmc.axis do TransformControls riêng
    // của nó tự raycast lúc hover/down, pickPathAnywhereAt) đều test TRƯỚC vô điều kiện, "nuốt" mất cú bấm
    // ngay cả khi đang bấm THẲNG vào 1 nhân vật/camera đứng gần/trên đường path — kể cả khi KHÔNG tự thấy
    // pmc.axis khác null lúc kiểm tra thủ công, vì listener pointerdown RIÊNG của pathMoveControls (gắn
    // thẳng canvas, luôn chạy TRƯỚC handler React này ở bubble phase) đã tự raycast + set pmc.axis ngay
    // trong CHÍNH cú bấm đang xử lý, trước khi handler này kịp đọc. Bấm TRÚNG THẲNG 1 nhân vật/camera thì
    // luôn ưu tiên chọn vật thể đó — kiểm tra pickMannequinAt NGAY ĐẦU, trước mọi nhánh liên quan tới path,
    // và nếu trúng thì chủ động HUỶ LUÔN pmc.axis vừa bị set (tắt tạm pmc.enabled, bật lại ở
    // handlePointerUp/handlePointerLeave như pattern đã có sẵn cho ring/scale) để nó không tiếp tục kéo dở.
    const directHitObject = pickMannequinAt(e.clientX, e.clientY);
    if (directHitObject) {
      if (pathMoveControlsRef.current) {
        pathMoveControlsRef.current.enabled = false;
        pathMoveControlsRef.current.axis = null;
      }
    } else {
      // SỬA (phản hồi thật user: "bên path cũng có chức năng kéo to nhỏ") — kiểm tra TRÚNG ô vuông mid-shaft
      // của path TRƯỚC khi rơi vào nhánh "chọn/bỏ chọn path" bên dưới — cùng thứ tự ưu tiên đã áp dụng cho
      // nhân vật (moveMidAxis kiểm tra trước pickPathAnywhereAt), tránh pickPathAnywhereAt (bắt rộng, gồm cả
      // vùng quanh tâm path) vô tình nuốt mất cú bấm nhắm vào ô vuông scale.
      const pathMoveMidAxis = selectedPathIdRef.current ? pickPathMoveMidHandleAt(e.clientX, e.clientY) : null;
      if (pathMoveMidAxis) {
        if (pathMoveControlsRef.current) pathMoveControlsRef.current.enabled = false;
        (e.target as Element).setPointerCapture(e.pointerId);
        beginPathScaleDrag(pathMoveMidAxis, e.clientX);
        return;
      }
      // SỬA (phản hồi thật user: "bấm vào mũi tên biến mất đi" — bấm trúng mũi tên pathMoveControls thì
      // listener riêng của nó (gắn thẳng canvas, chạy trước handler React này) đã set axis nội bộ, nhưng
      // thiếu dòng chặn tương đương "if (tc?.axis) return;" bên nhân vật (xem dưới) nên code vẫn chạy tiếp
      // xuống pickPathAnywhereAt — mũi tên không chồng lên đường path nên trả về false, path bị tưởng "bấm
      // trượt" và deselectWholePath() ngay, làm cả tay cầm biến mất. Chặn sớm y hệt pattern nhân vật.
      if (pathMoveControlsRef.current?.axis) return;
      // SỬA (phản hồi thật user: "kiểm tra tình trạng bắt chuột của path và vật thể, nhiều lúc bắt hay
      // lộn" — lỗi thật phát hiện: mũi tên tay cầm RIÊNG của nhân vật/camera ĐANG CHỌN (transformControlsRef)
      // vươn dài ra xa hơn hẳn bounding-box hẹp dùng để test "bấm trúng nhân vật" (pickMannequinAt, thu hẹp
      // 30% bề ngang — xem HORIZONTAL_HIT_SCALE) — nếu path vẽ cắt ngang đúng vùng "mũi tên vươn ra nhưng
      // ngoài bounding-box" đó, directHitObject phía trên trả về false (coi như bấm trượt nhân vật), code
      // rơi xuống đây tưởng là bấm path thật — NHƯNG listener native của transformControlsRef (chạy TRƯỚC,
      // y hệt lý do pmc.axis ở trên) đã tự bắt trúng mũi tên và set axis rồi, 2 bên tranh chấp cùng lúc.
      // Chặn sớm y hệt pmc.axis ngay phía trên — ưu tiên để tay cầm nhân vật tự xử lý kéo của nó, không
      // chọn nhầm path.
      if (transformControlsRef.current?.axis) return;
      // SỬA (nhiều path) — pickPathAnywhereAt giờ trả về ĐÚNG id path bị trúng (null = trượt hết), thay
      // cho boolean cũ (giả định chỉ có đúng 1 path tồn tại). Trúng 1 path KHÁC path đang chọn thì chuyển
      // chọn (bỏ path cũ, chọn path mới) — trúng ĐÚNG path đang chọn thì không làm gì thêm (để tay cầm di
      // chuyển/pickPathMoveMidHandleAt phía trên tự xử lý kéo của nó).
      if (pathsRef.current.size > 0) {
        const hitId = pickPathAnywhereAt(e.clientX, e.clientY);
        if (hitId) {
          if (selectedPathIdRef.current !== hitId) {
            if (selectedPathIdRef.current) deselectWholePath();
            selectWholePath(hitId);
          }
          return;
        }
        if (selectedPathIdRef.current) deselectWholePath();
      }
    }
    // SỬA (phản hồi thật user, nút "Control camera") — đang bật điều khiển trực tiếp camera (chỉ có nghĩa
    // khi CŨNG đang "Enter camera view") thì MỌI cú bấm-kéo trong khung đều là orbit camera đó, bỏ qua
    // hẳn việc dò trúng ring/scale/nhân vật khác bên dưới (không có ý nghĩa gì khi đang "đứng trong" 1
    // camera, không nhìn thấy gì khác để bấm trúng).
    if (cameraViewActiveRef.current && cameraViewControlRef.current && controlledOrbitRef.current) {
      (e.target as Element).setPointerCapture(e.pointerId);
      controlDragRef.current = {
        dragging: true,
        startX: e.clientX,
        startY: e.clientY,
        startAzimuth: controlledOrbitRef.current.az,
        startPitch: controlledOrbitRef.current.pitch,
      };
      return;
    }
    const tc = transformControlsRef.current;
    // SỬA (phản hồi thật user, gửi ảnh mẫu tay cầm dịch chuyển Blender: ô vuông mid-shaft giờ GỘP LUÔN
    // chức năng kéo to/nhỏ — xem beginScaleDrag/applyScaleDrag) — kiểm tra TRÚNG ô vuông TRƯỚC ring/tc,
    // chỉ ở mode "move" (ô vuông chỉ hiện ở mode này, xem syncGizmoVisibility).
    const moveMidAxis = gizmoModeRef.current === "move" && attachedGroupRef.current ? pickMoveMidHandleAt(e.clientX, e.clientY) : null;
    if (moveMidAxis) {
      if (tc) tc.enabled = false;
      (e.target as Element).setPointerCapture(e.pointerId);
      beginScaleDrag(moveMidAxis, e.clientX);
      return;
    }
    // SỬA (phản hồi thật user: "mũi tên và quả cầu sáng lên điều khiển chuột như bị đơ" — overlay canvas
    // mini giờ pointer-events:none (xem JSX), nên việc bấm trúng vòng xoay (ring) phải kiểm tra lại NGAY
    // TẠI ĐÂY, trên canvas chính — y hệt cách pickRotateRingAt làm trước khi tách camera riêng, chỉ khác
    // là raycast nhắm vào mini-scene/camera riêng của khối cầu (pickGizmoRingAt). Kiểm tra TRÚNG ring
    // TRƯỚC tc?.axis (lý do y hệt bug cũ: TransformControls tự raycast lúc hover, tc.axis có thể đã khác
    // null dù chưa trúng hẳn mũi tên, nếu kiểm tra tc?.axis trước sẽ chặn mất pickGizmoRingAt).
    // SỬA (phản hồi thật user: "bỏ nút Di chuyển/Xoay, hiện luôn cả 2") — chỉ cần có nhân vật đang được
    // chọn là raycast ring, không còn phụ thuộc mode nữa (vòng xoay giờ luôn hiện cùng tay cầm dịch
    // chuyển).
    // SỬA (phản hồi thật user: "mũi tên và quả cầu sáng lên điều khiển chuột như bị đơ" — overlay canvas
    // mini giờ pointer-events:none (xem JSX), nên việc bấm trúng vòng xoay (ring) phải kiểm tra lại NGAY
    // TẠI ĐÂY, trên canvas chính — y hệt cách pickRotateRingAt làm trước khi tách camera riêng, chỉ khác
    // là raycast nhắm vào mini-scene/camera riêng của khối cầu (pickGizmoRingAt). Kiểm tra TRÚNG ring
    // TRƯỚC tc?.axis (lý do y hệt bug cũ: TransformControls tự raycast lúc hover, tc.axis có thể đã khác
    // null dù chưa trúng hẳn mũi tên, nếu kiểm tra tc?.axis trước sẽ chặn mất pickGizmoRingAt).
    // SỬA (phản hồi thật user: "bỏ nút Di chuyển/Xoay, hiện luôn cả 2") — chỉ cần có nhân vật đang được
    // chọn là raycast ring, không còn phụ thuộc mode nữa (vòng xoay giờ luôn hiện cùng tay cầm dịch
    // chuyển).
    // SỬA (phản hồi thật user, gửi ảnh mẫu 2 nút "Di chuyển"/"Xoay" — xem gizmoModeRef) — chỉ raycast
    // vòng xoay khi đang ở mode "rotate", không còn luôn bật như trước.
    // SỬA (phản hồi thật user: gửi video quay lại — dù vòng xoay đã ẨN lúc "Motions" bật (gizmoSuppressedRef/
    // hideForMotion, xem syncGizmoVisibility), raycast ở đây TRƯỚC GIỜ không hề kiểm tra ẩn/hiện — vẫn bắt
    // trúng đúng toạ độ world của vòng xoay VÔ HÌNH, kéo vẫn xoay được cả người (chỉ không thấy vòng tròn,
    // chỉ thấy số độ nổi lên) — khoá hình không đủ, phải chặn ngay từ bước bắt chuột thì mới THẬT SỰ không
    // xoay được như user khẳng định phải vậy.
    const hitAxis =
      gizmoModeRef.current === "rotate" && attachedGroupRef.current && !gizmoSuppressedRef.current
        ? pickGizmoRingAt(e.clientX, e.clientY)
        : null;
    if (hitAxis) {
      // SỬA (phản hồi thật user: "mũi tên vừa kéo di chuyển vừa xoay nhân vật" — mũi tên dài ra (size 1.5)
      // chồng lấn nhiều hơn với khối cầu (bán kính 0.5) ở cùng vị trí ngang hông, nên 1 cú bấm trúng vùng
      // chồng lấn khiến CẢ TransformControls (tc) lẫn ring-drag tự viết đều khởi động cùng lúc —
      // TransformControls có listener pointerdown/pointermove RIÊNG gắn thẳng vào canvas (không qua
      // handler React này), nên chỉ return ở đây KHÔNG đủ để chặn nó. Phải chủ động tắt tc.enabled ngay
      // khi biết chắc đây là thao tác xoay ring — TransformControls tự kiểm tra enabled ở mỗi pointermove
      // nội bộ nên các bước kéo tiếp theo sẽ bị nó bỏ qua, không còn tranh chấp vị trí nhân vật nữa. Bật
      // lại enabled ở handlePointerUp/handlePointerLeave khi kết thúc kéo ring.
      if (tc) tc.enabled = false;
      (e.target as Element).setPointerCapture(e.pointerId);
      beginRingDrag(hitAxis, e.clientX, e.clientY);
      return;
    }
    if (tc?.axis) return;
    // SỬA (xem ghi chú đầy đủ ở đầu handlePointerDown, "yêu cầu chỉ khi thoát Motions mới có tác dụng") —
    // đang ở chế độ chỉnh dáng IK (poseEditCharacterUrlRef) thì coi như LUÔN bấm TRƯỢT mọi nhân vật/vật thể
    // khác (ép hit về null) — không chọn/gắn gizmo gì thêm, nhưng VẪN rơi xuống đúng nhánh orbit-drag ở
    // cuối hàm như bấm trượt nền bình thường (xem ghi chú "chức năng xoay lưới 3D bị mất" ngay trên), nên
    // xoay/kéo lưới 3D bằng chuột trái vẫn hoạt động bình thường suốt lúc đang chỉnh dáng.
    const hit = poseEditCharacterUrlRef.current ? null : directHitObject;
    // SỬA (phản hồi thật user: "chưa có nút gộp nhiều nhân vật lại để lưu dáng cả nhóm") — khi đang bật
    // "Chọn nhiều" (multiSelectModeRef), bấm TRÚNG 1 nhân vật KHÔNG chọn/gắn gizmo như bình thường nữa —
    // chỉ toggle có/không trong danh sách nhóm (multiSelectedUrlsRef, giữ ĐÚNG THỨ TỰ bấm) rồi return sớm,
    // không rơi xuống logic selectCharacter/gizmo bên dưới.
    // SỬA (phản hồi thật user: "chức năng xoay lưới 3D bị mất" — bản trước return sớm NGAY CẢ khi bấm
    // KHÔNG trúng nhân vật nào (hit=null, vd bấm nền để xoay góc nhìn), chặn đứng luôn orbit-drag trong
    // lúc đang bật "Chọn nhiều" — từ khi đổi sang chọn nhân vật bằng DANH SÁCH TÊN (không cần bấm vào mô
    // hình 3D nữa), không còn lý do gì để chặn xoay lưới khi bấm trượt nền nữa — chỉ return sớm khi THỰC
    // SỰ bấm trúng 1 nhân vật (hitCharUrl có giá trị), còn bấm hụt thì rơi xuống orbit-drag bình thường.
    if (multiSelectModeRef.current) {
      const hitCharUrl = hit ? ((hit.userData.characterUrl as string) ?? null) : null;
      if (hitCharUrl) {
        const idx = multiSelectedUrlsRef.current.indexOf(hitCharUrl);
        if (idx >= 0) multiSelectedUrlsRef.current.splice(idx, 1);
        else multiSelectedUrlsRef.current.push(hitCharUrl);
        setMultiSelectedUrls([...multiSelectedUrlsRef.current]);
        return;
      }
    }
    // SỬA (phản hồi thật user: "Motions đã sáng lên, chỉ khi nào nhấp vào nút này lần nữa mới bỏ chọn —
    // trong khi đang chọn thì không kéo di chuyển nhân vật được, chỉ có xoay lưới 3D thôi") — đang "khoá"
    // vào ĐÚNG nhân vật này (Motions đang sáng) thì: (1) bấm TRÚNG lại thân nhân vật đó KHÔNG được coi là
    // 1 cú "chọn" bình thường (vốn return sớm, không kéo xoay được gì) — rơi xuống NGAY dưới để bắt đầu
    // xoay góc nhìn như bấm chỗ trống; (2) bấm chỗ TRỐNG KHÔNG được tự ý bỏ chọn/thoát pose-edit nữa (trước
    // đây bấm hụt tay cầm IK rơi xuống đây, lỡ tay bấm trúng nền la liệt làm mất luôn trạng thái đang
    // chỉnh) — chỉ có ĐÚNG nút "Motions" nổi góc trên-trái mới thoát được.
    const poseEditLockedUrl = poseEditCharacterUrlRef.current;
    const hitUrl = hit ? ((hit.userData.characterUrl as string) ?? null) : null;
    const hitIsLockedCharacter = !!poseEditLockedUrl && hitUrl === poseEditLockedUrl;
    if (hit && !hitIsLockedCharacter) {
      // SỬA (phản hồi thật user: "bấm lại vào nhân vật đang chuyển động thì hiện gizmo VÀ hiện thêm bảng
      // thông số nổi") — SỬA LẦN 2 (phản hồi thật user: "bảng thông số hiện ra, nhấp vào lưới 3D [bấm chỗ
      // trống -> deselectCharacter] làm bảng biến mất, sau đó nhấp lại vào nhân vật thì bảng KHÔNG hiện lại
      // nữa dù vẫn đang chuyển động" — bug do điều kiện CŨ chỉ mở bảng khi "bấm LẠI đúng nhân vật ĐANG
      // chọn" (alreadySelected), nhưng sau khi bấm chỗ trống thì attachedGroupRef đã về null, lần bấm nhân
      // vật kế tiếp bị tính là "chọn mới", không mở bảng) — bỏ hẳn điều kiện alreadySelected: CHỈ CẦN nhân
      // vật bấm trúng ĐANG có động tác active (hasActiveMotion) là mở gizmo + bảng nổi, bất kể đây là lần
      // chọn đầu, chọn lại sau khi bỏ chọn, hay bấm lại nhân vật đang chọn sẵn — đúng tinh thần "bấm vào
      // nhân vật đang chuyển động là điều khiển được nó", không phân biệt trạng thái chọn trước đó.
      const hasActiveMotion = hitUrl ? !!motionMixersRef.current.get(hitUrl)?.clipName : false;
      selectCharacter(hit);
      if (hasActiveMotion) {
        gizmoSuppressedRef.current = false;
        motionPanelOpenRef.current = true;
      }
      return;
    }
    if (attachedCharacterUrlRef.current && !poseEditLockedUrl) {
      deselectCharacter();
    }
    // SỬA (phản hồi thật user, "Enter camera view") — đang "đứng trong" 1 camera cụ thể thì KHÔNG cho
    // kéo-chuột-xoay orbit tự do nữa (camera xem trước lúc này PHẢI khớp tuyệt đối với camera đang xem,
    // kéo lung tung sẽ ghi đè startAzimuth/startPitch sai, hỏng luôn giá trị "Exit camera view" cần trả
    // về) — khách phải bấm "Exit camera view" trước mới xoay tự do lại được.
    if (cameraViewActiveRef.current) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    orbitDragRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      startAzimuth: inspectAzimuthRef.current,
      startPitch: inspectPitchRef.current,
    };
  }
  function handlePointerMove(e: React.PointerEvent) {
    if (ikDraggingRef.current) {
      applyIKHandDrag(e.clientX, e.clientY);
      return;
    }
    // SỬA (phản hồi thật user: "chuột phải di chuyển lưới 3D có thể kéo cả 3D") — pan: dịch điểm ngắm
    // orbit (inspectTargetRef) theo đúng mặt phẳng màn hình hiện tại (right/up suy từ az/pitch/roll, công
    // thức y hệt computeOrbitUpVector dùng để đặt "up" của camera thật — tránh pan bị lệch trục khi đang
    // nghiêng Dutch angle hoặc nhìn gần đỉnh đầu). Nhân thêm distance để tốc độ pan luôn CẢM THẤY đều nhau
    // dù đang zoom gần/xa (zoom gần mà pan theo hằng số cố định sẽ "bay" quá nhanh so với cảnh).
    if (panDragRef.current.dragging) {
      const dx = e.clientX - panDragRef.current.startX;
      const dy = e.clientY - panDragRef.current.startY;
      const az = inspectAzimuthRef.current;
      const pitch = inspectPitchRef.current;
      const roll = inspectRollRef.current;
      const dir = new THREE.Vector3(
        -Math.sin(az) * Math.cos(pitch),
        -Math.sin(pitch),
        -Math.cos(az) * Math.cos(pitch)
      ).normalize();
      const up = computeOrbitUpVector(az, pitch, roll, new THREE.Vector3());
      const right = new THREE.Vector3().crossVectors(dir, up).normalize();
      const panScale = Math.max(0.0015, inspectDistanceRef.current * 0.0015);
      const nextTarget = panDragRef.current.startTarget.clone();
      nextTarget.addScaledVector(right, -dx * panScale);
      nextTarget.addScaledVector(up, dy * panScale);
      inspectTargetRef.current.copy(nextTarget);
      return;
    }
    if (controlDragRef.current.dragging && controlledOrbitRef.current) {
      const dx = e.clientX - controlDragRef.current.startX;
      const dy = e.clientY - controlDragRef.current.startY;
      const MIN_PITCH = (-80 * Math.PI) / 180;
      const MAX_PITCH = (85 * Math.PI) / 180;
      controlledOrbitRef.current.az = controlDragRef.current.startAzimuth - dx * 0.01;
      controlledOrbitRef.current.pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, controlDragRef.current.startPitch - dy * 0.01));
      return;
    }
    if (ringDragRef.current.dragging) {
      applyRingDrag(e.clientX, e.clientY);
      return;
    }
    if (scaleDragRef.current.dragging) {
      applyScaleDrag(e.clientX);
      return;
    }
    if (pathScaleDragRef.current.dragging) {
      applyPathScaleDrag(e.clientX);
      return;
    }
    // SỬA (phản hồi thật user: "khi chuột vào đường tròn nào thì đường tròn đó chuyển sang màu vàng... các
    // đường tròn khác tạm thời ẩn đi" — rê chuột (không kéo gì) qua khung 3D lúc đang ở chế độ "rotate" +
    // có nhân vật chọn thì luôn kiểm tra xem đang ở trên vòng nào để cập nhật hover; không trúng vòng nào
    // thì updateRingHover(null) tự trả lại đủ cả 3 vòng.
    // SỬA LẦN 2 (phản hồi thật user: "ra ngoài mới vàng, không cố định" — rê chuột NHANH, trình duyệt chỉ
    // gửi toạ độ CUỐI CÙNG của mỗi khung hình, bỏ qua các điểm chuột đã lướt qua giữa chừng, nên có lúc
    // dải mỏng của vòng tròn bị "nhảy qua" mà không có điểm mẫu nào rơi trúng) — dùng getCoalescedEvents()
    // (API chuẩn trình duyệt, trả về MỌI vị trí chuột thật sự đã đi qua kể từ lần pointermove trước, kể cả
    // khi trình duyệt gộp lại thành 1 sự kiện) để kiểm tra từng điểm, không chỉ điểm cuối — ưu tiên điểm
    // nào trúng ring trước thì dùng kết quả đó ngay.
    // SỬA (phản hồi thật user: "tay di chuột nếu kéo nhanh bị trượt không bắt chuột nữa" — khối
    // pickGizmoRingAt bên dưới (dò xem chuột đang ở trên cung vòng xoay nào) trước đây chạy VÔ ĐIỀU KIỆN
    // mỗi pointermove, kể cả khi đang giữa 1 lượt KÉO THẬT của TransformControls (tc.dragging=true, kéo
    // tay cầm dịch chuyển) — rê chuột NHANH, các điểm toạ độ trong getCoalescedEvents() dễ "quét" ngang
    // qua đúng vùng (ảo, vòng xoay lúc này đã ẨN nhưng pickGizmoRingAt không biết, vẫn tính theo toạ độ
    // THẬT của vòng) khiến hitAxis trúng giữa chừng cú kéo, rồi dòng "tc.axis = null" (thêm ở lần sửa
    // trước, để ring thắng khi cả 2 cùng trúng lúc HOVER) VÔ TÌNH xoá mất trục đang kéo ngay giữa chừng —
    // TransformControls mất dấu trục đang thao tác, tưởng như "trượt tay, không bắt chuột nữa". Thêm điều
    // kiện chặn hẳn khối này khi tc đang dragging thật — hover-detect/ring-ưu-tiên chỉ còn ý nghĩa lúc
    // KHÔNG kéo gì cả, đang kéo tay cầm dịch chuyển thì để yên TransformControls tự lo, không can thiệp.
    // SỬA (phản hồi thật user, gửi ảnh mẫu 2 nút "Di chuyển"/"Xoay" — xem gizmoModeRef) — hover-detect
    // (tô sáng + phồng vòng) chỉ còn ý nghĩa ở mode "rotate".
    // SỬA (phản hồi thật user: gửi video — vòng xoay ẩn lúc "Motions" bật nhưng hover-detect vẫn chạy
    // ngầm) — thêm !gizmoSuppressedRef.current, cùng lý do với hitAxis ở handlePointerDown.
    if (gizmoModeRef.current === "rotate" && attachedGroupRef.current && !gizmoSuppressedRef.current) {
      {
        const native = e.nativeEvent as PointerEvent;
        const coalesced =
          typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
        let hitAxis: "x" | "y" | "z" | null = null;
        for (const ev of coalesced.length > 0 ? coalesced : [native]) {
          hitAxis = pickGizmoRingAt(ev.clientX, ev.clientY);
          if (hitAxis) break;
        }
        updateRingHover(hitAxis);
        // SỬA (phản hồi thật user: "chỉ số bắt chuột nhạy quá, nhiều khi bắt cả tay kéo lẫn vòng tròn xoay 1
        // lúc" — tay cầm di chuyển (vòng tròn, mũi tên) và vòng xoay giờ nằm CÙNG 1 độ cao (ngang hông), vùng
        // bắt 2 bên có thể chồng lấn nhau. TransformControls tự raycast + tô vàng mũi tên riêng, HOÀN TOÀN
        // ĐỘC LẬP với pickGizmoRingAt (không biết gì về nhau) — nên có lúc cả 2 cùng sáng vàng 1 lúc, trông
        // như "bắt nhầm cả 2". Listener nội bộ của TransformControls gắn thẳng vào canvas nên LUÔN chạy
        // TRƯỚC handler React này (bubble phase, như đã ghi chú ở handlePointerDown) — tận dụng thứ tự đó,
        // hễ ring bắt trúng trục nào thì ép tc.axis = null NGAY SAU, loại bỏ hẳn kết quả raycast riêng của
        // TransformControls cho đúng khung hình này — ring luôn THẮNG khi cả 2 cùng trúng (trừ khối scale,
        // đã kiểm tra riêng ở trên), khớp đúng quy tắc ưu tiên đã áp dụng lúc kéo thật (xem
        // handlePointerDown) và lúc ẩn/hiện (syncGizmoVisibility). CHỈ áp dụng lúc đang HOVER (tc không
        // dragging) — xem điều kiện chặn ở trên.
        if (hitAxis) {
          const tc = transformControlsRef.current;
          if (tc) tc.axis = null;
        }
      }
    } else if (gizmoModeRef.current === "move" && attachedGroupRef.current && !transformControlsRef.current?.dragging) {
      // SỬA (phản hồi thật user, gửi ảnh mẫu tay cầm dịch chuyển Blender) — y hệt logic hover ring ở trên
      // nhưng cho 3 ô vuông mid-shaft (kéo = scale) — tô sáng khi hover, ép tc.axis=null nếu trúng để
      // không bị TransformControls tự raycast tranh chấp (cùng lý do với nhánh rotate ở trên).
      const moveMidHoverAxis = pickMoveMidHandleAt(e.clientX, e.clientY);
      updateMoveMidHandleHover(moveMidHoverAxis);
      if (moveMidHoverAxis) {
        const tc = transformControlsRef.current;
        if (tc) tc.axis = null;
      }
    }
    if (!orbitDragRef.current.dragging) return;
    const dx = e.clientX - orbitDragRef.current.startX;
    const dy = e.clientY - orbitDragRef.current.startY;
    inspectAzimuthRef.current = orbitDragRef.current.startAzimuth - dx * 0.01;
    const MIN_PITCH = (10 * Math.PI) / 180;
    const MAX_PITCH = (85 * Math.PI) / 180;
    inspectPitchRef.current = Math.min(MAX_PITCH, Math.max(MIN_PITCH, orbitDragRef.current.startPitch + dy * 0.01));
  }
  // SỬA (phản hồi thật user, 2 ảnh mẫu "Enter camera view"/"Exit camera view (Esc)") — chuyển khung xem
  // CHÍNH sang nhìn xuyên ĐÚNG 1 vật thể camera cụ thể (xem updateCamera ở trên) — CHỦ ĐỘNG qua nút bấm,
  // KHÔNG còn tự động mỗi lần chọn preset như trước (đã sửa ở setCameraView). Lưu lại góc orbit hiện tại
  // TRƯỚC khi vào, để exitCameraView() trả về ĐÚNG góc nhìn cũ thay vì nhảy về mặc định.
  function enterCameraView(group: THREE.Group) {
    // SỬA (phản hồi thật user: tự vào camera view NGAY lúc đặt camera mới — xem setCameraView) — nếu
    // ĐANG xem qua 1 camera KHÁC rồi (vd đặt liên tiếp nhiều camera), phải LÀM LẠI thân máy camera CŨ
    // visible=true trước, nếu không nó mồ côi vĩnh viễn ở trạng thái ẩn (savedOrbitRef bên dưới cũng
    // không được ghi đè sai, vì inspectAzimuth/Pitch/Distance KHÔNG đổi trong lúc đang xem camera nào cả).
    if (cameraViewActiveRef.current && cameraViewActiveRef.current !== group) {
      cameraViewActiveRef.current.visible = true;
    }
    if (!savedOrbitRef.current) {
      savedOrbitRef.current = {
        az: inspectAzimuthRef.current,
        pitch: inspectPitchRef.current,
        dist: inspectDistanceRef.current,
        roll: inspectRollRef.current,
      };
    }
    cameraViewActiveRef.current = group;
    group.visible = false; // ẩn thân máy/khung dây khi đang "đứng trong" nó — đứng NGAY tại mắt camera, thấy thân máy chắn hết khung hình mới lạ
    onCameraViewActiveChanged?.(true, (group.userData.characterUrl as string) ?? null);
    forceRerender((n) => n + 1);
  }
  function exitCameraView() {
    const group = cameraViewActiveRef.current;
    if (group) group.visible = true;
    cameraViewActiveRef.current = null;
    // SỬA (phản hồi thật user, nút "Control camera") — thoát camera view thì cũng tắt luôn chế độ điều
    // khiển trực tiếp (không còn ý nghĩa gì khi không còn "đứng trong" camera nào cả).
    cameraViewControlRef.current = false;
    controlledOrbitRef.current = null;
    if (savedOrbitRef.current) {
      inspectAzimuthRef.current = savedOrbitRef.current.az;
      inspectPitchRef.current = savedOrbitRef.current.pitch;
      inspectDistanceRef.current = savedOrbitRef.current.dist;
      inspectRollRef.current = savedOrbitRef.current.roll;
      savedOrbitRef.current = null;
    }
    onCameraViewActiveChanged?.(false, null);
    forceRerender((n) => n + 1);
  }
  // SỬA (phản hồi thật user, gửi ảnh mẫu nút "Control camera") — bật/tắt chế độ kéo-chuột-xoay TRỰC TIẾP
  // camera đang xem (yêu cầu đang ở trong "Enter camera view" mới có tác dụng gì). Tính quỹ đạo orbit BAN
  // ĐẦU từ vị trí/hướng THẬT hiện tại của camera — nếu đã có Look-at thì orbit quanh ĐÚNG điểm đó (đúng
  // trực giác "camera đang nhắm gì thì xoay quanh đúng cái đó"), chưa có thì orbit quanh 1 điểm giả định 3
  // đơn vị phía trước (dọc hướng camera đang nhìn) — đủ hợp lý để bắt đầu điều khiển ngay, không cần Look-at
  // trước.
  // Tách riêng phần TÍNH quỹ đạo orbit ban đầu (dùng chung cho cả bật "Control camera" LẪN lần lăn chuột
  // ĐẦU TIÊN trong lúc xem camera — xem handleWheel bên dưới) — tính từ vị trí/hướng THẬT hiện tại của
  // camera, orbit quanh Look-at nếu có, không thì quanh 1 điểm giả định 3 đơn vị phía trước.
  function computeControlledOrbit(group: THREE.Group) {
    const lookAt = group.userData.lookAt as THREE.Vector3 | undefined;
    const target =
      lookAt?.clone() ??
      group.position.clone().add(new THREE.Vector3(0, 0, -1).applyQuaternion(group.quaternion).multiplyScalar(3));
    const dir = new THREE.Vector3().subVectors(group.position, target);
    const dist = Math.max(0.2, dir.length());
    const horiz = Math.sqrt(dir.x * dir.x + dir.z * dir.z);
    const az = Math.atan2(dir.x, dir.z);
    const pitch = Math.atan2(dir.y, horiz);
    return { target, az, pitch, dist };
  }
  function setControlCameraActive(active: boolean) {
    cameraViewControlRef.current = active;
    if (active) {
      const group = cameraViewActiveRef.current;
      if (group) controlledOrbitRef.current = computeControlledOrbit(group);
    } else {
      controlledOrbitRef.current = null;
    }
    forceRerender((n) => n + 1);
  }
  // SỬA (phát hiện qua console lỗi user chụp: "Unable to preventDefault inside passive event listener
  // invocation" lặp lại liên tục mỗi lần lăn chuột) — hàm này TRƯỚC ĐÂY gắn qua prop React `onWheel`
  // (xem JSX cuối file): kể từ React 17, listener "wheel" ở root được React tự gắn PASSIVE để tối ưu hiệu
  // năng cuộn trang, khiến e.preventDefault() bên trong bị TRÌNH DUYỆT ÂM THẦM BỎ QUA (chỉ in cảnh báo đỏ ở
  // console, không throw lỗi) — nghĩa là mỗi lần lăn chuột để zoom khung 3D, trang WEB BÊN NGOÀI cũng cuộn
  // THEO LUÔN (preventDefault không có tác dụng thật), dồn vài lần là khung 3D bị cuộn lệch khỏi khung chứa/
  // container co kích thước sai (ResizeObserver nhận state 0 hoặc bất thường) — khớp đúng mô tả user "khi
  // có dòng chữ Camera preview, di chuyển [lăn chuột] vài lần là màn hình đen". Sửa triệt để bằng cách gắn
  // listener "wheel" này qua addEventListener THẬT (native, không qua React) với { passive: false } tường
  // minh (xem effect riêng gắn/gỡ listener, đặt ngay sau khai báo hàm) — đây là cách DUY NHẤT ép trình duyệt
  // chấp nhận preventDefault() trên sự kiện wheel kể từ khi các trình duyệt đổi default sang passive. Đổi
  // tham số từ React.WheelEvent sang kiểu tối thiểu (deltaY + preventDefault) để dùng chung được cho cả
  // WheelEvent gốc của DOM.
  function handleWheel(e: { deltaY: number; preventDefault: () => void }) {
    // SỬA (phản hồi thật user: xoay góc nhìn giờ luôn bật) — zoom bằng lăn chuột cũng luôn hoạt động,
    // không còn cần bật "Xem chi tiết"/"Di chuyển" trước.
    e.preventDefault();
    // SỬA (phản hồi thật user: "cho không gian lưới to ra và các nút hiển thị thế này" — gửi kèm ảnh chụp
    // lúc zoom hết cỡ, camera chúc sát xuống thảm, lưới phủ kín cả khung hình, không còn thấy nhân vật hay
    // bối cảnh gì nữa) — MIN_DIST cũ 2.5 cho zoom gần tới mức vô dụng này. Nâng lên 4.5, vẫn đủ gần để nhìn
    // rõ nhân vật nhưng không còn lọt thỏm giữa lưới trống nữa.
    // SỬA (phản hồi thật user: "cho khối 3D và nhân vật zoom to nhỏ thêm" — nới rộng cả 2 đầu: zoom VÀO gần
    // hơn (MIN_DIST 4.5 → 3, vẫn trên ngưỡng vô dụng 2.5 từng gặp) và zoom RA xa hơn (MAX_DIST 13 → 20) để
    // thấy được cả khối 3D/nhiều nhân vật cùng lúc khi cần.
    // SỬA (phản hồi thật user: "mở ra hình to quá và không zoom to nhỏ được" — khi đang "Enter camera
    // view" mà CHƯA bật "Control camera", lăn chuột trước đây bị chặn HẲN, nhưng nhiều preset (vd "Front
    // close-up") đặt camera RẤT GẦN sau mấy lần rút ngắn khoảng cách theo yêu cầu trước đó, khiến khung
    // hình mặc định quá to mà không có cách nào chỉnh lại trừ khi bấm thêm nút "Control camera") — ĐỔI
    // sang: lăn chuột LUÔN zoom được ngay (đổi khoảng cách camera-điểm nhắm) dù chưa bật "Control camera"
    // — chỉ riêng việc KÉO CHUỘT xoay góc mới còn cần bật "Control camera" (xem handlePointerDown, hành vi
    // can thiệp mạnh hơn nên vẫn giữ nguyên yêu cầu bật trước). Tự tính quỹ đạo orbit ban đầu NGAY TẠI ĐÂY
    // (computeControlledOrbit) nếu chưa có sẵn (vd chưa từng bật Control camera lần nào).
    if (cameraViewActiveRef.current) {
      if (!controlledOrbitRef.current) {
        controlledOrbitRef.current = computeControlledOrbit(cameraViewActiveRef.current);
      }
      controlledOrbitRef.current.dist = Math.min(20, Math.max(0.3, controlledOrbitRef.current.dist + e.deltaY * 0.01));
      return;
    }
    // SỬA (phản hồi thật user: "cho zoom 3D to nhỏ thêm" — nới rộng tiếp cả 2 đầu lần nữa: MIN_DIST 3 → 1.2
    // (gần hơn nữa để xem chi tiết tay/mặt nhân vật) và MAX_DIST 20 → 32 (xa hơn nữa để bao trọn nhiều nhân
    // vật/khối cảnh lớn cùng lúc).
    const MIN_DIST = 1.2;
    const MAX_DIST = 32;
    inspectDistanceRef.current = Math.min(MAX_DIST, Math.max(MIN_DIST, inspectDistanceRef.current + e.deltaY * 0.01));
  }
  // Gắn listener "wheel" THẬT (không qua React, xem lý do ở khai báo handleWheel phía trên) với
  // { passive: false } tường minh — đây là effect DUY NHẤT phụ trách việc này, chạy 1 lần lúc mount.
  // handleWheel chỉ đọc/ghi REF (không đọc state/props đổi theo render) nên dùng closure từ lần render ĐẦU
  // vẫn an toàn, không bị "stale" dù effect có dependency rỗng.
  useEffect(() => {
    const el = wheelMountRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => handleWheel(e);
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => el.removeEventListener("wheel", onNativeWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // SỬA (phản hồi thật user, nút phóng to ⛶) — đồng bộ isFullscreen theo sự kiện "fullscreenchange" của
  // TRÌNH DUYỆT (không chỉ đọc lúc bấm nút) — bắt đúng cả trường hợp khách bấm phím Esc thoát fullscreen
  // trực tiếp, nút vẫn tự đổi lại icon đúng trạng thái thay vì đứng yên hiển thị sai.
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === wheelMountRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  // SỬA (phản hồi thật user: "muốn xoay 3d chỉ cần giữ chuột phải và trái là xoay" — xoay giờ LUÔN bật,
  // không còn khái niệm "chế độ Xem chi tiết" nữa) — nút cũ "Xem chi tiết" đổi thành "Reset góc nhìn",
  // chỉ còn tác dụng đưa camera về đúng góc mặc định (hữu ích sau khi đã kéo lung tung).
  function resetView() {
    inspectAzimuthRef.current = INSPECT_DEFAULTS.azimuth;
    inspectPitchRef.current = INSPECT_DEFAULTS.pitch;
    inspectDistanceRef.current = INSPECT_DEFAULTS.distance;
    inspectRollRef.current = 0;
    // SỬA (phản hồi thật user, thêm pan chuột phải) — "Reset góc nhìn" phải trả cả điểm ngắm đã bị pan về
    // đúng vị trí mặc định, không chỉ riêng góc/khoảng cách, nếu không nhân vật có thể biến mất khỏi khung
    // sau khi pan rồi bấm reset.
    inspectTargetRef.current.set(INSPECT_TARGET_DEFAULT.x, INSPECT_TARGET_DEFAULT.y, INSPECT_TARGET_DEFAULT.z);
  }
  // THÊM (tính năng "tạo dáng từ ảnh" — phản hồi thật user: "áp dáng xong tay trông thẳng dù số liệu
  // đúng") — gốc vấn đề là azimuth camera CỐ ĐỊNH trong không gian THẾ GIỚI, trong khi spine.twist của
  // AI trả về xoay cả thân người quanh trục đứng theo từng ảnh khác nhau — cùng 1 azimuth camera có thể
  // vô tình NHÌN THẲNG VÀO hướng cánh tay gập (tay chiếu lên màn hình thành 1 điểm/đoạn ngắn, trông như
  // thẳng dù thực ra đang gập rất sâu — hiệu ứng y hệt nhìn 1 cây bút chĩa thẳng vào mắt). Verify bằng
  // test trực tiếp: cùng bộ góc tay giống hệt nhau, chỉ đổi dấu spine.twist (+30 vs -30) hoặc tự xoay
  // camera sang góc khác là thấy NGAY tay có gập hay không — xác nhận đây là lỗi hiển thị do góc nhìn,
  // không phải lỗi quy đổi góc→xương. Sửa: xoay NGƯỢC azimuth camera theo đúng độ xoay spine.twist, giữ
  // góc nhìn TƯƠNG ĐỐI so với thân người luôn cố định bất kể AI trả spine.twist bao nhiêu — không triệt
  // tiêu hoàn toàn mọi trường hợp (vẫn còn trục khác có thể gây hiệu ứng tương tự), nhưng xử lý đúng
  // nguyên nhân đã verify thực tế gặp phải.
  // SỬA (lỗi thật user phát hiện: áp dáng SAM 3D Body có bodyYaw lớn (vd -146°) — tay đã hạ đúng góc (đo
  // trực tiếp bằng toạ độ xương xác nhận), nhưng NHÌN GIỐNG HỆT "giơ ngang" vì hàm này trước giờ CHỈ bù
  // theo spine.twist (góc nhỏ, vai xoay so với hông) — hoàn toàn bỏ qua bodyYaw (góc xoay CẢ NGƯỜI so với
  // camera, có thể rất lớn, set qua handleCharacterRotate) — camera gần như đứng yên trong khi NHÂN VẬT
  // đã xoay hẳn hướng khác, gây đúng kiểu ảo giác "tay chĩa thẳng vào mắt camera" đã ghi chú ở trên, chỉ
  // là do bodyYaw thay vì spine.twist. Cộng dồn CẢ 2 góc (bodyYawDeg mặc định 0 — giữ nguyên hành vi cũ ở
  // mọi nơi gọi CHƯA kịp truyền tham số mới) — ĐÃ KIỂM CHỨNG TRỰC QUAN (test trực tiếp bodyYaw=-146.59,
  // camera xoay theo đúng, nhìn rõ tay hạ thấp thay vì trông như giơ ngang).
  function focusViewCounteringTwist(spineTwistDeg: number, bodyYawDeg = 0) {
    inspectAzimuthRef.current = INSPECT_DEFAULTS.azimuth - ((spineTwistDeg + bodyYawDeg) * Math.PI) / 180;
    inspectPitchRef.current = INSPECT_DEFAULTS.pitch;
    inspectDistanceRef.current = INSPECT_DEFAULTS.distance;
    inspectRollRef.current = 0;
    inspectTargetRef.current.set(INSPECT_TARGET_DEFAULT.x, INSPECT_TARGET_DEFAULT.y, INSPECT_TARGET_DEFAULT.z);
  }
  // SỬA (phản hồi thật user: bấm trúng nhân vật LUÔN gắn gizmo rồi, xem handlePointerDown) — nút bỏ chọn
  // rời rạc, gỡ hẳn tay cầm khỏi nhân vật đang chọn (giống bấm chỗ trống, nhưng có nút bấm trực tiếp).
  function deselectCharacter() {
    const tc = transformControlsRef.current;
    const wasCamera = attachedGroupRef.current?.userData.isCameraObject === true;
    tc?.detach();
    if (tc) tc.getHelper().visible = false;
    hideRotateRings();
    updateRingHover(null);
    attachedGroupRef.current = null;
    attachedCharacterUrlRef.current = null;
    // SỬA (phản hồi thật user: bỏ chọn nhân vật thì đóng luôn bảng thông số nổi nếu đang mở — nhân vật
    // vẫn tiếp tục chuyển động bình thường, chỉ ẩn phần UI điều khiển đi).
    gizmoSuppressedRef.current = false;
    motionPanelOpenRef.current = false;
    if (wasCamera) onCameraSelect?.(null);
    else onCharacterSelect?.(null);
    forceRerender((n) => n + 1);
  }
  function handlePointerUp() {
    // SỬA (phản hồi thật user, gửi ảnh Thanh niên_2 lệch khỏi path sau khi co giãn — xem ghi chú đầy đủ ở
    // objectChange của pathMoveControls/pathPointControls) — commit NGAY TRƯỚC khi tắt dragging=false, vì
    // applyPathScaleDrag() (gọi từ handlePointerMove, chạy TRƯỚC handlePointerUp mỗi lần buông chuột) chỉ
    // còn dời group thật (rẻ), không báo lên state cha nữa — làm điều đó ở đây, ĐÚNG 1 lần.
    if (pathScaleDragRef.current.dragging) {
      const drag = pathScaleDragRef.current;
      const path = pathsRef.current.get(drag.pathId);
      if (path?.targetUrl && drag.targetGroup) {
        reportTransform(drag.targetGroup, path.targetUrl);
        onCharacterElevate?.(path.targetUrl, drag.targetGroup.position.y);
        onCharacterWorldXZ?.(path.targetUrl, drag.targetGroup.position.x, drag.targetGroup.position.z);
        if (onCharacterMove) {
          const nx = Math.min(1, Math.max(0, drag.targetGroup.position.x / 5 + 0.5));
          const depth = Math.min(5, Math.max(0, -drag.targetGroup.position.z));
          const ny = depthToY2DResolved(depth, groundCalibRef.current, horizonYRef.current, 5);
          onCharacterMove(path.targetUrl, { x: nx, y: ny });
        }
      }
    }
    ikDraggingRef.current = null;
    orbitDragRef.current.dragging = false;
    panDragRef.current.dragging = false;
    ringDragRef.current.dragging = false;
    scaleDragRef.current.dragging = false;
    pathScaleDragRef.current.dragging = false;
    controlDragRef.current.dragging = false;
    updateRingHover(null);
    updateRingDragVisual(0, 0, 0, false);
    // SỬA (phản hồi thật user: "mũi tên vừa kéo di chuyển vừa xoay") — bật lại TransformControls đã tắt
    // tạm lúc beginRingDrag (xem handlePointerDown), nếu không tay cầm dịch chuyển sẽ bị đơ vĩnh viễn sau
    // lần đầu kéo ring.
    // SỬA (nghi vấn user: "nửa dưới vòng tròn không bắt chuột" — bản trước BẬT LẠI enabled=true vô điều
    // kiện, có thể đè mất tc.enabled=false mới tắt tạm ở beginRingDrag khi vẫn còn đang kéo ring). SỬA LẦN
    // 2 (bỏ hẳn khái niệm mode) — chỉ bật lại khi còn nhân vật đang được chọn (không phụ thuộc mode nữa).
    if (transformControlsRef.current) transformControlsRef.current.enabled = !!attachedGroupRef.current;
    // Bật lại tay cầm di chuyển path đã tắt tạm lúc beginPathScaleDrag (xem handlePointerDown), cùng lý
    // do với transformControlsRef ở trên.
    if (pathMoveControlsRef.current) pathMoveControlsRef.current.enabled = !!selectedPathIdRef.current;
  }
  function handlePointerLeave() {
    orbitDragRef.current.dragging = false;
    panDragRef.current.dragging = false;
    ringDragRef.current.dragging = false;
    scaleDragRef.current.dragging = false;
    pathScaleDragRef.current.dragging = false;
    updateRingHover(null);
    updateRingDragVisual(0, 0, 0, false);
    if (transformControlsRef.current) transformControlsRef.current.enabled = !!attachedGroupRef.current;
    if (pathMoveControlsRef.current) pathMoveControlsRef.current.enabled = !!selectedPathIdRef.current;
    // SỬA LẠI (phản hồi thật user: "mũi tên XYZ có hiện ra nhưng không di chuyển được") — bản trước gọi
    // pointerUp(null) ở ĐÂY (pointerleave), nhưng pointerleave bắn ra ngay khi CON TRỎ CHUỘT vượt ra
    // khỏi biên khung 3D nhỏ — chuyện XẢY RA GẦN NHƯ NGAY LẬP TỨC với bất kỳ cú kéo trục X nào (khung
    // 3D nhỏ hơn hẳn biên độ kéo thực tế), nên vừa bấm kéo là bị ép huỷ dragging=false tức thì, gizmo
    // coi như không kéo được gì. Pointer CAPTURE mà TransformControls tự đặt lên canvas lúc pointerdown
    // (xem TransformControls.js onPointerDown) đã đảm bảo pointerup THẬT (khi khách thả nút chuột) vẫn
    // luôn được bắt đúng trên canvas dù thả ở đâu — nên không cần ép tắt ở pointerleave nữa, chỉ dựa vào
    // listener window-level pointerup thật (bên dưới) làm an toàn kép cho trường hợp thả chuột ra ngoài
    // cả trình duyệt.
  }

  return (
    <div
      // SỬA (phản hồi thật user: cửa sổ RỘNG nhưng KHÔNG đủ cao — "aspect-[4/3] w-full" ép chiều cao tính
      // theo chiều rộng (rộng càng lớn, cao tính ra càng lớn theo), vượt hẳn khoảng trống dọc thật của
      // khung chứa trên màn hình rộng/thấp, khung 3D TRÀN ra ngoài vùng nhìn thấy — đẩy các nút mép trên
      // (Di chuyển/gizmo, position:absolute top-1.5 TÍNH THEO CHÍNH KHUNG NÀY) ra khỏi màn hình, dù vẫn
      // tồn tại trong trang (xác nhận qua DevTools: phần tử có thật, chỉ không nhìn thấy). Thêm max-h-full
      // để trình duyệt tự ưu tiên chiều cao thật của khung chứa cha (đã có chiều cao xác định qua flexbox
      // h-screen/flex-1/stretch) khi nó NHỎ hơn 4:3 tính ra — khung 3D co lại vừa khung chứa, Three.js tự
      // resize theo đúng kích thước thật (xem ResizeObserver trong effect dựng renderer), không vỡ gì cả.
      // SỬA (phản hồi thật user: "em đổi con chuột thành mũi tên đi" — cursor-move (icon 4 mũi tên ✥) đổi
      // sang cursor-default (mũi tên chuột bình thường của hệ điều hành).
      ref={wheelMountRef}
      className="relative aspect-[4/3] max-h-full w-full touch-none overflow-hidden rounded-lg bg-zinc-900 cursor-default"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={mountRef} className="absolute inset-0" />
      {/* SỬA (phản hồi thật user, gửi ảnh mẫu Blender: đường nét đứt + nhãn độ hiện ra lúc kéo xoay bằng
          vòng cung — xem updateRingDragVisual. display:none mặc định, chỉ bật lúc đang kéo. */}
      {/* SỬA (phát hiện lúc test thật: "chưa có đường bán kính" — <svg> là "replaced element", "absolute
          inset-0" KHÔNG tự giãn kích thước thật của nó như div thường (mặc định trình duyệt co về đúng
          300×150), khiến đường kẻ toạ độ ĐÚNG nhưng nằm ngoài khung nhỏ xíu 300×150 đó, bị overflow-hidden
          của wheelMountRef cắt mất hoàn toàn — không phải lỗi tính toán toạ độ) — thêm w-full h-full ép
          SVG giãn đúng bằng khung cha thật, khớp với toạ độ x1/y1/x2/y2 đã tính theo kích thước khung cha. */}
      <svg ref={ringDragSvgRef} className="pointer-events-none absolute inset-0 z-20 h-full w-full" style={{ display: "none" }}>
        <line stroke="#000000" strokeOpacity={0.6} strokeWidth={5} strokeDasharray="10 6" x1={0} y1={0} x2={0} y2={0} ref={ringDragLineShadowRef} />
        <line ref={ringDragLineRef} stroke="#ffd400" strokeWidth={3} strokeDasharray="10 6" strokeLinecap="round" />
      </svg>
      <div
        ref={ringDragLabelRef}
        className="pointer-events-none absolute z-20 whitespace-nowrap rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white"
        style={{ display: "none" }}
      />
      {/* SỬA (phản hồi thật user, ảnh mẫu banner "Camera view: following the current camera. Exit to
          navigate freely.") — chỉ hiện khi đang "đứng trong" 1 camera (cameraViewActiveRef), đọc ref
          TRỰC TIẾP lúc render (cùng pattern với cụm "✕ Bỏ chọn" bên dưới — forceRerender sau khi mutate
          ref đủ để JSX này tự cập nhật, không cần thêm state riêng). */}
      {cameraViewActiveRef.current && (
        <div
          className="absolute left-1.5 top-1.5 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 text-[11px] font-medium text-white shadow"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span>Đang xem qua camera — bấm thoát để xoay tự do lại</span>
          {/* SỬA (phản hồi thật user, gửi ảnh mẫu nút "Control camera") — bật lên để kéo chuột/lăn chuột
              xoay/zoom TRỰC TIẾP đúng camera đang xem (mặc định khoá hẳn orbit tự do trong lúc xem qua
              camera) — đọc cameraViewControlRef TRỰC TIẾP lúc render, cùng pattern forceRerender. */}
          <button
            type="button"
            onClick={() => setControlCameraActive(!cameraViewControlRef.current)}
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium text-white ${
              cameraViewControlRef.current ? "bg-fuchsia-500 hover:bg-fuchsia-400" : "bg-white/15 hover:bg-white/25"
            }`}
          >
            🎮 Control camera
          </button>
          <button
            type="button"
            onClick={exitCameraView}
            className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/25"
          >
            Exit camera view (Esc)
          </button>
        </div>
      )}
      {/* SỬA (phản hồi thật user, gửi ảnh mẫu banner "Editing path / Save (Esc) / Cancel": "hiện tại mình
          chưa có các nút như trên em tạo các nút này và ứng dụng của nó") — banner giữa-trên khung 3D,
          chỉ hiện lúc đang bật path mode. Save (giữ path, nhân vật đang chọn tự đi theo path nếu có — xem
          savePathMode) và Cancel (huỷ path đang vẽ dở — xem cancelPathMode) đặt NGAY CẠNH NHAU, khớp đúng
          bố cục ảnh mẫu. stopPropagation để bấm nút không bị khung 3D "nuốt" thành 1 điểm path mới. */}
      {pathModeActive && (
        <div
          className="absolute left-1/2 top-1.5 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/80 px-3 py-1.5 text-[11px] font-medium text-white shadow"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="flex items-center gap-1.5">
            <svg viewBox="-2 0 28 24" width="14" height="14" fill="none" stroke="#5eead4" strokeWidth={1.8} strokeLinecap="round">
              <path d="M0 7 Q 12 26 24 7" />
            </svg>
            Editing path
          </span>
          <button
            type="button"
            onClick={savePathMode}
            className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-black hover:bg-white/90"
          >
            Save (Esc)
          </button>
          <button
            type="button"
            onClick={cancelPathMode}
            className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/25"
          >
            Cancel
          </button>
        </div>
      )}
      {/* SỬA (phản hồi thật user: "khi ta vẽ đường ta nhấn save thì đường đó được lưu lại, nếu ta muốn di
          chuyển ta nhấp chuột vào bất cứ điểm nào trên đường vừa vẽ nó cũng sáng lên và tay cầm di chuyển
          cũng hiện lên, lúc này ta có thể di chuyển — còn nếu muốn chỉnh sửa ta phải nhấn vào nút Editing
          path phía bên trên, sau đó mới chỉnh sửa được bằng cách chọn vào các dấu chấm tròn") — banner
          RIÊNG, chỉ hiện lúc path đã LƯU đang ở trạng thái "selected" (bấm trúng path, xem selectWholePath
          trong handlePointerDown) — KHÔNG trùng với banner "Editing path/Save/Cancel" ở trên (đó chỉ hiện
          lúc đang ở submode chỉnh từng điểm). Bấm "Editing path" ở ĐÂY mới thật sự vào submode đó (xem
          enterEditPathSubmode); "Xong" chỉ đơn giản bỏ chọn, không đổi gì. */}
      {selectedPathId && !pathModeActive && (
        <div
          className="absolute left-1/2 top-1.5 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/80 px-3 py-1.5 text-[11px] font-medium text-white shadow"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="flex items-center gap-1.5">
            <svg viewBox="-2 0 28 24" width="14" height="14" fill="none" stroke="#facc15" strokeWidth={1.8} strokeLinecap="round">
              <path d="M0 7 Q 12 26 24 7" />
            </svg>
            Path đã chọn — kéo để di chuyển
          </span>
          <button
            type="button"
            onClick={enterEditPathSubmode}
            className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-black hover:bg-white/90"
          >
            Editing path
          </button>
          <button
            type="button"
            onClick={deselectWholePath}
            className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/25"
          >
            Xong
          </button>
        </div>
      )}
      {/* SỬA (phản hồi thật user: "tách cho khối cầu ra 1 camera riêng biệt" — canvas NHỎ riêng cho khối
          cầu xoay, đặt vị trí bằng CSS left/top (tính mỗi khung hình trong effect "ring gizmo" ở trên,
          chiếu toạ độ hông nhân vật lên màn hình qua camera CHÍNH), nhưng TỰ RENDER bằng renderer/camera
          RIÊNG hoàn toàn độc lập — camera đó đứng yên mãi mãi nên khối cầu luôn giữ đúng 1 hình dạng dù
          camera chính xoay góc nào. display mặc định "none", effect tự bật khi có nhân vật được chọn.
          SỬA (phản hồi thật user: "mũi tên và quả cầu sáng lên điều khiển chuột như bị đơ" — overlay này
          TRƯỚC có pointer-events:auto + stopPropagation, chặn HẾT chuột trong cả vùng hình vuông 220×220,
          kể cả phần trong suốt không có vòng tròn nào — vì tay cầm dịch chuyển đã quay lại ngang hông
          (trùng chỗ overlay này), mũi tên bên dưới bị "nuốt" mất tương tác. Đổi sang pointer-events:none —
          overlay giờ chỉ để HIỂN THỊ (canvas render riêng), hoàn toàn trong suốt với chuột; việc bấm/kéo
          ring chuyển hẳn về xử lý từ canvas 3D CHÍNH (xem handlePointerDown/handlePointerMove chính). */}
      <div ref={gizmoRingWrapRef} className="pointer-events-none absolute z-10" style={{ display: "none", width: GIZMO_RING_SIZE, height: GIZMO_RING_SIZE }}>
        <div ref={gizmoRingMountRef} className="h-full w-full" />
      </div>
      {/* SỬA (phản hồi thật user: "bấm lại vào nhân vật đang chuyển động thì hiện gizmo VÀ hiện thêm bảng
          thông số Tốc độ/Trim/Mirror NỔI ngay cạnh nhân vật trong khung 3D, kéo di chuyển được") — vị trí
          (left/top) do loop() ở effect "ring gizmo" tự đặt mỗi khung hình (bám theo nhân vật, cộng thêm độ
          lệch khách tự kéo — motionPanelDragOffsetRef); hiện/ẩn qua motionPanelOpenRef (bật khi bấm LẠI
          đúng nhân vật đang chọn mà nhân vật đó đang có động tác active — xem handlePointerDown). GIÁ TRỊ
          (speed/trim/mirror) nhận controlled từ component cha (motionPanelParams/onMotionPanelChange) —
          dùng CHUNG state với panel Flair cố định ở sidebar trái, không tự giữ bản sao riêng. pointerdown ở
          header stopPropagation để không bị khung 3D lớn phía dưới "nuốt" mất thành thao tác xoay camera. */}
      <div ref={motionPanelWrapRef} className="absolute z-20 w-56" style={{ display: "none" }} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
        {motionPanelParams && (
          <div className="space-y-3 rounded-lg border border-zinc-700 bg-zinc-900/95 p-3 shadow-xl backdrop-blur">
            <div
              className="-m-1 flex cursor-grab items-center justify-between rounded p-1 active:cursor-grabbing"
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget as Element).setPointerCapture(e.pointerId);
                motionPanelDraggingRef.current = {
                  dragging: true,
                  startX: e.clientX,
                  startY: e.clientY,
                  startOffsetX: motionPanelDragOffsetRef.current.x,
                  startOffsetY: motionPanelDragOffsetRef.current.y,
                };
              }}
              onPointerMove={(e) => {
                if (!motionPanelDraggingRef.current.dragging) return;
                e.stopPropagation();
                const d = motionPanelDraggingRef.current;
                motionPanelDragOffsetRef.current = {
                  x: d.startOffsetX + (e.clientX - d.startX),
                  y: d.startOffsetY + (e.clientY - d.startY),
                };
              }}
              onPointerUp={(e) => {
                motionPanelDraggingRef.current.dragging = false;
                (e.currentTarget as Element).releasePointerCapture(e.pointerId);
              }}
            >
              <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                <span className="text-zinc-600">⠿</span>
                {motionPanelLabel || "Động tác"}
              </span>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  motionPanelOpenRef.current = false;
                }}
                className="text-zinc-500 hover:text-zinc-200"
              >
                ×
              </button>
            </div>
            <label className="block">
              <span className="mb-1 flex items-center justify-between text-[11px] text-zinc-400">
                <span>Tốc độ</span>
                <span>{motionPanelParams.speed.toFixed(2)}x</span>
              </span>
              <input
                type="range"
                min={0.25}
                max={2}
                step={0.05}
                value={motionPanelParams.speed}
                onChange={(e) => onMotionPanelChange?.({ speed: Number(e.target.value) })}
                className="w-full accent-fuchsia-500"
              />
            </label>
            <div>
              <span className="mb-1 flex items-center justify-between text-[11px] text-zinc-400">
                <span>Cắt đoạn</span>
                <span>
                  {Math.round(motionPanelParams.trimStart * 100)}% – {Math.round(motionPanelParams.trimEnd * 100)}%
                </span>
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={0}
                  max={0.98}
                  step={0.01}
                  value={motionPanelParams.trimStart}
                  onChange={(e) => onMotionPanelChange?.({ trimStart: Math.min(Number(e.target.value), motionPanelParams.trimEnd - 0.02) })}
                  className="w-full accent-fuchsia-500"
                />
                <input
                  type="range"
                  min={0.02}
                  max={1}
                  step={0.01}
                  value={motionPanelParams.trimEnd}
                  onChange={(e) => onMotionPanelChange?.({ trimEnd: Math.max(Number(e.target.value), motionPanelParams.trimStart + 0.02) })}
                  className="w-full accent-fuchsia-500"
                />
              </div>
            </div>
            {motionPanelMirrorAvailable && (
              <label className="flex items-center justify-between text-[11px] text-zinc-300">
                <span>Mirror (lật trái-phải)</span>
                <input
                  type="checkbox"
                  checked={motionPanelParams.mirror}
                  onChange={(e) => onMotionPanelChange?.({ mirror: e.target.checked })}
                  className="h-4 w-4 accent-fuchsia-500"
                />
              </label>
            )}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onMotionPanelStop?.()}
              className="w-full rounded-lg border border-zinc-700 px-3 py-1.5 text-[11px] text-zinc-200 hover:border-fuchsia-500"
            >
              ⏹ Dừng (về dáng đứng mặc định)
            </button>
          </div>
        )}
      </div>
      {/* SỬA (phản hồi thật user, gửi ảnh mẫu 2 nút icon "Di chuyển"/"Xoay" — xem gizmoModeRef) — cụm 2
          nút CHỌN MODE, đặt ngay TRÊN cụm path/fullscreen (cùng cạnh trái, xếp thành 1 dải dọc), tách
          biệt hẳn 2 thao tác dịch chuyển/xoay nhân vật thay vì kết hợp cả 2 qua hover như trước. Nút đang
          chọn tô màu fuchsia để biết đang ở mode nào. */}
      <div
        className="absolute bottom-[90px] left-1.5 flex flex-col items-center gap-1 rounded-lg border border-zinc-700 bg-black/40 p-1"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setGizmoMode("move")}
          title="Di chuyển nhân vật"
          className={`flex h-8 w-8 items-center justify-center rounded-md ${
            gizmoMode === "move" ? "bg-fuchsia-600 text-white" : "text-zinc-300 hover:bg-zinc-800"
          }`}
        >
          {/* SỬA (phản hồi thật user, gửi ảnh mẫu icon "Di chuyển"/"Xoay" kiểu CAD) — thay ký tự Unicode
              tạm (✥) bằng SVG mũi tên 4 hướng thật (icon "move" chuẩn, dạng dấu cộng + đầu mũi tên 2 cạnh
              mỗi đầu), đúng dáng ảnh mẫu thay vì ký tự font tuỳ trình duyệt hiển thị khác nhau. */}
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <polyline points="5 9 2 12 5 15" />
            <polyline points="9 5 12 2 15 5" />
            <polyline points="15 19 12 22 9 19" />
            <polyline points="19 9 22 12 19 15" />
            <line x1="2" y1="12" x2="22" y2="12" />
            <line x1="12" y1="2" x2="12" y2="22" />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => setGizmoMode("rotate")}
          title="Xoay nhân vật"
          className={`flex h-8 w-8 items-center justify-center rounded-md ${
            gizmoMode === "rotate" ? "bg-fuchsia-600 text-white" : "text-zinc-300 hover:bg-zinc-800"
          }`}
        >
          {/* SỬA (phản hồi thật user, gửi ảnh zoom cận icon mẫu: "nút xoay chưa đúng hình anh vẽ" — ảnh
              mẫu là 2 MŨI TÊN CONG đối xứng tạo thành vòng tròn (kiểu "autorenew"/"sync xoay"), không phải
              1 mũi tên cong đơn như bản trước (kiểu "refresh") — đổi sang đúng path 2 mũi tên chuẩn, vẫn
              giữ chấm thoi giữa tâm.
              SỬA LẦN 2 (phản hồi thật user: "cho hình nút bấm xoay to thêm" — tăng 18 -> 24px, gần kín hẳn
              khung nút 32px (h-8 w-8), dễ nhìn rõ hình dạng 2 mũi tên hơn hẳn size cũ. */}
          <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
            <path d="M12,6v3l4,-4l-4,-4v3c-4.42,0 -8,3.58 -8,8c0,1.57 0.46,3.03 1.24,4.26L6.7,14.8C6.25,13.97 6,13.02 6,12c0,-3.31 2.69,-6 6,-6zm6.76,1.74L17.3,9.2c0.44,0.84 0.7,1.79 0.7,2.8c0,3.31 -2.69,6 -6,6v-3l-4,4l4,4v-3c4.42,0 8,-3.58 8,-8c0,-1.57 -0.46,-3.03 -1.24,-4.26z" />
            <rect x="10.6" y="10.6" width="2.8" height="2.8" transform="rotate(45 12 12)" />
          </svg>
        </button>
      </div>
      {/* SỬA LẦN 2 (phản hồi thật user, gửi ảnh chụp khoanh đỏ: "đổi vị trí xuống ô màu đỏ anh vẽ") — dời
          cụm 2 nút "vẽ path" + "phóng to toàn màn hình" từ góc trên-phải (sát cụm gizmo) xuống GÓC DƯỚI-
          TRÁI khung 3D, khớp đúng vị trí user khoanh đỏ (sát mép trái, sát đáy khung — gần dải icon
          Objects/Characters/... bên ngoài). stopPropagation giữ nguyên để không bị khung 3D "nuốt" mất
          thành thao tác xoay/zoom camera. */}
      <div
        className="absolute bottom-1.5 left-1.5 flex flex-col items-center gap-1 rounded-lg border border-zinc-700 bg-black/40 p-1"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={togglePathMode}
          title="Vẽ path trên lưới 3D"
          className={`flex h-8 w-8 items-center justify-center rounded-md ${
            pathModeActive ? "bg-fuchsia-600 text-white" : "text-zinc-300 hover:bg-zinc-800"
          }`}
        >
          {/* SỬA (phản hồi thật user, gửi ảnh mẫu icon path: "thay hình nút này cho anh") — thay emoji
              〰️ bằng SVG đúng dáng ảnh mẫu: 2 nút vuông ở 2 đầu, 1 nút thoi ở giữa, nối bằng 2 đường
              cong nét đứt tạo hình chữ V — khớp kiểu icon "anchor point/path" trong ảnh.
              SỬA LẦN 2 (phản hồi thật user, gửi lại đúng ảnh mẫu: "phải thế này" — bản trước toàn bộ cùng
              1 màu (currentColor), ảnh mẫu rõ ràng nút GIỮA màu xanh mint khác hẳn 2 nút góc màu trắng) —
              tô cứng màu xanh mint (#5eead4) cho đúng nút thoi giữa, 2 nút góc + đường nét đứt giữ nguyên
              currentColor (trắng/xám tuỳ trạng thái nút).  */}
          {/* SỬA LẦN 3 (phản hồi thật user: "của mình em tạo thành góc nhọn, hình anh vẽ nó có góc rộng
              hơn" — nâng điểm đáy, góc mở rộng hơn).
              SỬA LẦN 4 (phản hồi thật user: "hình anh đưa cho em là hình VÒNG CUNG mà sao em làm hình chữ
              V" — gốc của vấn đề: bản trước dùng 2 ĐƯỜNG CONG RIÊNG BIỆT, mỗi đường chỉ nối 1 đầu tới đúng
              điểm đáy — dù mỗi đường tự nó là cong, 2 đường GẶP NHAU tại đáy với 2 hướng tiếp tuyến KHÁC
              NHAU, mắt nhìn ra vẫn thấy có "góc gãy" ở điểm nối, đúng y hệt hình chữ V. Đổi hẳn sang 1
              ĐƯỜNG CONG DUY NHẤT (1 path, 1 Bezier bậc 2 từ đầu này sang đầu kia, điểm điều khiển đặt THẤP
              hẳn xuống dưới đáy mong muốn) — mượt mà liền mạch suốt từ đầu tới cuối, không còn điểm gãy
              nào ở giữa, đúng dáng vòng cung/hình cười trong ảnh mẫu. */}
          {/* SỬA LẦN 5 (phản hồi thật user: "cho nó cong hơn" — tăng độ cong, hạ điểm điều khiển Q xuống
              sâu thêm (20 -> 26), đáy đường cong (tâm nút thoi) theo đó cũng xuống sâu hơn (13.5 -> 16.5).
              SỬA LẦN 6 (phản hồi thật user: "cho miệng mở rộng ra" — 2 đầu trên dang XA nhau hơn, từ
              5/19 ra 2/22.
              SỬA LẦN 7 (phản hồi thật user: "mở rộng thêm tý nữa" — 2/22 đã sát mép viewBox 24, không còn
              chỗ nới thêm trong khung cũ — nới RỘNG viewBox ra (-2..26, tức 28 đơn vị) để có chỗ đẩy 2 đầu
              ra tới tận mép 0/24, "miệng" rộng thêm 1 khấc nữa mà không bị cắt hình. */}
          <svg viewBox="-2 0 28 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
            <path d="M0 7 Q 12 26 24 7" strokeDasharray="2.2 2.2" />
            <rect x="-1.7" y="5.3" width="3.4" height="3.4" rx="0.5" fill="currentColor" stroke="none" />
            <rect x="22.3" y="5.3" width="3.4" height="3.4" rx="0.5" fill="currentColor" stroke="none" />
            <rect x="10.1" y="14.6" width="3.8" height="3.8" fill="#5eead4" stroke="none" transform="rotate(45 12 16.5)" />
          </svg>
        </button>
        <button
          type="button"
          onClick={toggleFullscreen}
          title={isFullscreen ? "Thoát toàn màn hình" : "Phóng to toàn màn hình"}
          className={`flex h-8 w-8 items-center justify-center rounded-md text-base ${
            isFullscreen ? "bg-fuchsia-600 text-white" : "text-zinc-300 hover:bg-zinc-800"
          }`}
        >
          ⛶
        </button>
      </div>
      {/* SỬA (phản hồi thật user: gửi ảnh mẫu gizmo trục + nút "Reset view" đặt chung 1 cụm góc trên bên
          phải) — gộp gizmo (xem useEffect dựng gizmo phía trên) với nút reset góc nhìn vào cùng 1 cụm,
          thay cho nút "↺ Reset góc nhìn" đứng riêng lẻ ở góc trái trước đây. stopPropagation trên cả 2
          lớp (onPointerDown/onWheel) để bấm/lăn chuột trên cụm này không bị khung 3D lớn phía dưới "nuốt"
          mất thành thao tác xoay/zoom camera chính ngoài ý muốn. */}
      <div
        className="absolute right-1.5 top-1.5 flex flex-col items-center gap-1.5"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div ref={gizmoMountRef} className="h-[84px] w-[84px] cursor-pointer rounded-full bg-black/40" />
        <button
          type="button"
          onClick={resetView}
          className="rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white shadow hover:bg-black/70"
        >
          ↺ Reset góc nhìn
        </button>
      </div>
      {/* SỬA (phản hồi thật user: "khi nhấp chuột trái vào nhân vật cho mũi tên vector để di chuyển" —
          bỏ hẳn nút "Di chuyển" tách riêng, bấm TRÚNG nhân vật giờ LUÔN gắn gizmo ngay, xem
          handlePointerDown) — cụm nút dịch chuyển/xoay + bỏ chọn chỉ hiện khi đang có nhân vật được chọn
          (attachedCharacterUrlRef), không cần bật chế độ gì trước nữa. */}
      {/* SỬA (ảnh mẫu "Enter camera view") — cụm nút này giờ CHỈ hiện khi KHÔNG đang đứng trong 1 camera
          (!cameraViewActiveRef.current) — đứng chung vị trí (top-1.5 left-1.5) với banner "Exit camera
          view" phía trên, 2 cụm loại trừ nhau, tránh chồng đè. */}
      {/* SỬA (phản hồi thật user: gửi video tham khảo topview.ai — banner "Select an object to place onto
          [Cancel (Esc)]" nổi giữa trên cùng khung 3D lúc đang chờ bấm chọn đích cho "Place on object") —
          đặt top-center (khác cụm top-left ở trên, tránh chồng đè), chỉ hiện khi đang chờ (placeOnObjectPickUrl). */}
      {placeOnObjectPickUrl && (
        <div
          className="absolute left-1/2 top-1.5 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-[11px] font-medium text-white shadow"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span>Chọn 1 vật trong khung 3D để đặt lên</span>
          <button
            type="button"
            onClick={exitPlaceOnObjectPickMode}
            className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold hover:bg-white/20"
          >
            Huỷ (Esc)
          </button>
        </div>
      )}
      {!!onCharacterMove && attachedCharacterUrlRef.current && !cameraViewActiveRef.current && (
        // SỬA (lỗi thật phát hiện lúc test: bấm nút "Xoay"/"Dịch chuyển"/"Bỏ chọn" bị BỎ CHỌN NGAY LẬP
        // TỨC) — thiếu stopPropagation như cụm gizmo+reset ở trên: pointerdown trên nút này LAN ra tới
        // onPointerDown của khung 3D lớn bên dưới (bubbling qua cùng 1 cây DOM), bị hiểu nhầm là "bấm
        // chỗ trống" -> tự gọi deselectCharacter() TRƯỚC KHI onClick của nút kịp chạy.
        <div className="absolute left-1.5 top-1.5 flex gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
          {/* SỬA (phản hồi thật user, ảnh mẫu "Enter camera" tooltip) — chỉ hiện khi vật ĐANG CHỌN là 1
              camera (isCameraObject=true) — bấm vào là chuyển khung chính sang nhìn xuyên camera đó NGAY. */}
          {attachedGroupRef.current?.userData.isCameraObject === true && (
            <button
              type="button"
              onClick={() => enterCameraView(attachedGroupRef.current as THREE.Group)}
              className="rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white shadow hover:bg-black/70"
            >
              🎥 Enter camera view
            </button>
          )}
          {/* SỬA (phản hồi thật user: "nhấp chuột vào nhân vật, phía trên bên trái hiện chữ Motions, chọn
              vào nút đó nó sáng lên cho dễ nhận biết, xong nhấp lại để hoàn thành thì nút này vẫn hiện
              nhưng mờ hơn" — nút nổi NGAY trong cụm top-left có sẵn (cùng hàng với "✕ Bỏ chọn"/"Enter
              camera view", tránh chồng đè 2 cụm cùng vị trí absolute left-1.5 top-1.5 như lần đầu làm) —
              CHỈ hiện khi vật đang chọn là nhân vật THẬT, không phải camera (IK không áp dụng cho camera).
              Bấm 1 nút DUY NHẤT để bật/tắt — không cần mở tab Motions/bấm thêm nút phụ nào trong panel
              bên phải nữa. */}
          {attachedGroupRef.current?.userData.isCameraObject !== true && attachedCharacterUrlRef.current && (
            <button
              type="button"
              onClick={() => {
                const url = attachedCharacterUrlRef.current;
                if (!url) return;
                if (poseEditCharacterUrlRef.current === url) exitHandPoseMode();
                else enterHandPoseMode(url);
              }}
              title={
                poseEditCharacterUrlRef.current === attachedCharacterUrlRef.current
                  ? "Đang chỉnh dáng tay — bấm để hoàn thành"
                  : "Bấm để bắt đầu chỉnh dáng tay (IK)"
              }
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold shadow transition ${
                poseEditCharacterUrlRef.current === attachedCharacterUrlRef.current
                  ? "bg-fuchsia-500 text-white shadow-[0_0_10px_rgba(217,70,239,0.6)]"
                  : "bg-black/50 text-zinc-400 opacity-60 hover:opacity-90 hover:text-zinc-200"
              }`}
            >
              Motions
            </button>
          )}
          {/* SỬA (phản hồi thật user: "bỏ nút Di chuyển/Xoay, hiện luôn cả 2, hover bên nào ẩn bớt bên
              kia" — bỏ hẳn 2 nút test tạm thời trước đây (gizmoModeRef/setGizmoMode đã xoá), chỉ còn nút
              bỏ chọn. */}
          <button
            type="button"
            onClick={deselectCharacter}
            className="rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-medium text-white shadow hover:bg-black/70"
          >
            ✕ Bỏ chọn
          </button>
        </div>
      )}
      {/* SỬA (phản hồi thật user: "nút đặt tên dáng và lưu dáng đặt trong khung của ô này luôn") — ô "Lưu
          dáng" từng nổi RIÊNG ở góc bottom-left đã dọn vào LUÔN bảng "Chỉnh dáng toàn thân (IK)" bên dưới
          (xem cuối khối floatingBodyControls) — không còn 2 chỗ lưu dáng tách rời nữa. */}
      {/* SỬA (phản hồi thật user: gửi ảnh khoanh đỏ vị trí mới bên trong khung 3D + "chuyển vị trí chức
          năng chỉnh dáng toàn thân sang ô màu đỏ") — bảng nổi LỚN gồm nguyên khối "Chỉnh dáng toàn thân
          (IK)" (tiêu đề + hướng dẫn + Nắm tay/Khớp hông/Khớp cổ), đặt cạnh PHẢI khung 3D, cao gần hết chiều
          cao (căn giữa dọc) đúng vùng user khoanh đỏ — khác hẳn vị trí góc nhỏ bottom-right của bản "Nắm
          tay" cũ đã bỏ. max-h + overflow-y-auto để không tràn khỏi khung 3D ở màn hình thấp.
          SỬA (phản hồi thật user: "khi bỏ chọn Motions thì ô chỉnh dáng toàn thân cũng phải ẩn đi") — đổi
          điều kiện hiện từ "đang CHỌN nhân vật" (attachedCharacterUrlRef, luôn hiện dù chưa bật Motions)
          sang "đang BẬT Motions" (poseEditCharacterUrlRef — giống hệt điều kiện ô Lưu dáng bên dưới) — bấm
          "Motions" lần nữa để tắt (exitHandPoseMode xoá poseEditCharacterUrlRef) sẽ ẩn LUÔN cả bảng này,
          không chỉ còn selected mà vẫn hiện như trước. */}
      {poseEditCharacterUrlRef.current && (
        <div
          className="absolute right-2 top-1/2 max-h-[80%] w-60 -translate-y-1/2 overflow-y-auto rounded-xl bg-black/60 p-3 shadow"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Chỉnh dáng toàn thân (IK)</h3>
          <p className="mb-2 text-[10px] leading-snug text-zinc-500">
            Đang chỉnh — kéo quả cầu cam tại tay/chân, quả cầu hồng để đổi hướng bẻ khuỷu/gối. Bấm nút
            &quot;Motions&quot; (góc trên-trái khung 3D) để hoàn thành.
          </p>
          <div className="mb-2 space-y-1.5">
            {(["left", "right"] as const).map((side) => {
              const url = poseEditCharacterUrlRef.current as string;
              const current = floatingHandGripRef.current.get(url)?.[side] ?? 0;
              return (
                <label key={side} className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                  <span className="w-16 shrink-0">{side === "left" ? "Nắm tay trái" : "Nắm tay phải"}</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={current}
                    onChange={(e) => {
                      const amount = Number(e.target.value);
                      const prev = floatingHandGripRef.current.get(url) ?? { left: 0, right: 0 };
                      floatingHandGripRef.current.set(url, { ...prev, [side]: amount });
                      setHandGrip(url, side, amount);
                      forceRerender((n) => n + 1);
                    }}
                    className="w-full flex-1 accent-fuchsia-500"
                  />
                </label>
              );
            })}
          </div>
          {([
            { joint: "hip" as const, label: "Khớp hông" },
            { joint: "neck" as const, label: "Khớp cổ" },
          ]).map(({ joint, label }) => {
            const url = poseEditCharacterUrlRef.current as string;
            const pose = floatingBodyJointRef.current.get(url)?.[joint] ?? { lean: 0, bend: 0, twist: 0 };
            return (
              <div key={joint} className="mb-2">
                <p className="mb-1 text-[11px] font-medium text-zinc-400">{label}</p>
                <div className="space-y-1">
                  {([
                    { axis: "bend" as const, label: "Cúi / Ngửa" },
                    { axis: "lean" as const, label: "Nghiêng trái/phải" },
                    { axis: "twist" as const, label: "Xoay trái/phải" },
                  ]).map(({ axis, label: axisLabel }) => (
                    <label key={axis} className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                      <span className="w-20 shrink-0">{axisLabel}</span>
                      <input
                        type="range"
                        min={-60}
                        max={60}
                        step={1}
                        value={Math.round((pose[axis] * 180) / Math.PI)}
                        onChange={(e) => {
                          const valueRad = (Number(e.target.value) * Math.PI) / 180;
                          const prevPose = floatingBodyJointRef.current.get(url) ?? {
                            hip: { lean: 0, bend: 0, twist: 0 },
                            neck: { lean: 0, bend: 0, twist: 0 },
                          };
                          const nextJointPose = { ...prevPose[joint], [axis]: valueRad };
                          floatingBodyJointRef.current.set(url, { ...prevPose, [joint]: nextJointPose });
                          setBodyJointPose(url, joint, nextJointPose);
                          forceRerender((n) => n + 1);
                        }}
                        className="w-full flex-1 accent-fuchsia-500"
                      />
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
          {/* THÊM (phản hồi thật user: "cho vào ô chỉnh dáng toàn thân" — xem ghi chú đầy đủ ở
              floatingFootAdjustRef phía trên) — Khớp cổ CHÂN (ankle), KHÁC "Khớp cổ" ở trên (đó là khớp
              cổ/neck — tên trùng gây nhầm, user từng hỏi "chỉnh cổ chân đâu" khi nhìn nhầm 2 cái). Cấu
              trúc giống "Nắm tay" (lặp theo BÊN trái/phải) nhưng mỗi bên có 2 thanh trượt (gập/lật) thay vì
              1 — không dùng lại cấu trúc lặp theo JOINT như hip/neck (chỉ có đúng 1 "khớp" chân, phân biệt
              bằng BÊN, không phải bằng joint khác nhau). */}
          {(["left", "right"] as const).map((side) => {
            const url = poseEditCharacterUrlRef.current as string;
            const current = floatingFootAdjustRef.current.get(url)?.[side] ?? { bend: 0, twist: 0 };
            return (
              <div key={side} className="mb-2">
                <p className="mb-1 text-[11px] font-medium text-zinc-400">{side === "left" ? "Cổ chân trái" : "Cổ chân phải"}</p>
                <div className="space-y-1">
                  {([
                    { axis: "bend" as const, label: "Gập cổ chân", min: -50, max: 30 },
                    { axis: "twist" as const, label: "Lật cổ chân", min: -30, max: 30 },
                  ]).map(({ axis, label: axisLabel, min, max }) => (
                    <label key={axis} className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                      <span className="w-20 shrink-0">{axisLabel}</span>
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={1}
                        value={Math.round((current[axis] * 180) / Math.PI)}
                        onChange={(e) => {
                          const valueRad = (Number(e.target.value) * Math.PI) / 180;
                          const prevSide = floatingFootAdjustRef.current.get(url) ?? {
                            left: { bend: 0, twist: 0 },
                            right: { bend: 0, twist: 0 },
                          };
                          const nextSidePose = { ...prevSide[side], [axis]: valueRad };
                          floatingFootAdjustRef.current.set(url, { ...prevSide, [side]: nextSidePose });
                          setFootAnglePose(url, side, nextSidePose.bend, nextSidePose.twist);
                          forceRerender((n) => n + 1);
                        }}
                        className="w-full flex-1 accent-fuchsia-500"
                      />
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
          {/* SỬA (phản hồi thật user: "mình chỉ cần 2 nút thôi: 1 là nút đặt tên, 2 là nút lưu, khi khách
              bấm vào nút lưu thì sẽ hiện ra nơi để lưu") — gộp HẲN "Lưu dáng" (session-local,
              saveCurrentPoseAs) VÀ "Tải xuống dáng" (hộp thoại Save As của trình duyệt) thành ĐÚNG 1 nút,
              bấm 1 lần là làm CẢ 2 việc cùng lúc — bỏ hẳn 2 nút rời "Tải xuống dáng"/"Tải dáng lên" trước
              đó (cũng bỏ luôn input file ẩn/importPoseFileInputRef, không còn cần đọc file lên lại qua UI
              này nữa). */}
          {poseEditCharacterUrlRef.current && (
            <div className="mt-2 flex gap-1.5 border-t border-zinc-800 pt-2">
              <input
                type="text"
                value={floatingPoseNameDraft}
                onChange={(e) => setFloatingPoseNameDraft(e.target.value)}
                placeholder="Đặt tên dáng..."
                className="min-w-0 flex-1 rounded-lg border border-zinc-600 bg-zinc-900/80 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-fuchsia-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  const name = floatingPoseNameDraft.trim();
                  const poseUrl = poseEditCharacterUrlRef.current;
                  const entry = poseUrl ? characterIKRef.current.get(poseUrl) : null;
                  if (!name || !poseUrl || !entry) return;
                  saveCurrentPoseAs(poseUrl, name);
                  const bones = snapshotPoseBones(entry);
                  // SỬA (phản hồi thật user: "tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — ghi
                  // thêm modelUrl của ĐÚNG nhân vật đang tạo dáng vào file tải xuống, để sau này "Thư viện
                  // dáng" biết chính xác cần thêm model nào khi áp dáng này lúc chưa có nhân vật nào).
                  const modelUrl = characters.find((c) => c.url === poseUrl)?.modelUrl ?? "/models/man.glb";
                  const blob = new Blob([JSON.stringify({ name, modelUrl, bones }, null, 2)], { type: "application/json" });
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(blob);
                  a.download = `${name}.json`;
                  a.click();
                  URL.revokeObjectURL(a.href);
                  setFloatingPoseNameDraft("");
                  setFloatingPoseSavedFlash(true);
                  window.setTimeout(() => setFloatingPoseSavedFlash(false), 1500);
                }}
                disabled={!floatingPoseNameDraft.trim()}
                className="shrink-0 rounded-lg bg-fuchsia-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow hover:bg-fuchsia-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {floatingPoseSavedFlash ? "✓ Đã lưu" : "Lưu dáng"}
              </button>
            </div>
          )}
          {/* SỬA (phản hồi thật user: "em phải đặt nó trong ô tạo dáng nhân vật chứ" — khối "Chọn nhiều" +
              quản lý dáng NHÓM từng là 1 nút/bảng RIÊNG ở góc bottom-left, dời hẳn vào NGAY TRONG panel
              "Chỉnh dáng toàn thân (IK)" này — chỉ còn 1 chỗ duy nhất cho mọi thao tác tạo/lưu dáng, không
              rải rác nữa. Điều kiện hiện của panel bên ngoài (poseEditCharacterUrlRef.current) áp dụng
              chung cho khối này luôn — nghĩa là phải bật "Motions" cho 1 nhân vật trước mới thấy nút "Chọn
              nhiều" (khác version cũ KHÔNG cần điều kiện gì) — đánh đổi hợp lý vì user muốn gộp vào đúng 1
              chỗ. */}
          <div className="mt-2 border-t border-zinc-800 pt-2">
            <button
              type="button"
              onClick={toggleMultiSelectMode}
              className={`w-full rounded-lg px-2.5 py-1.5 text-[11px] font-semibold shadow transition ${
                multiSelectActive ? "bg-fuchsia-500 text-white" : "border border-zinc-600 text-zinc-300 hover:border-fuchsia-500"
              }`}
            >
              {multiSelectActive ? "Chọn nhiều (đang bật)" : "Chọn nhiều (lưu dáng cả nhóm)"}
            </button>
            {multiSelectActive && (
              <div className="mt-1.5">
                {/* SỬA (phản hồi thật user: "chọn nhiều chưa lưu được" — lỗi thật phát hiện: bảng nổi này
                    (đặt right-2, rộng w-60) che mất luôn phần khung 3D nơi 2+ nhân vật đang đứng, nên bấm
                    thẳng vào mô hình 3D để thêm vào nhóm KHÔNG TỚI ĐƯỢC chuột — đổi hẳn sang chọn bằng
                    DANH SÁCH TÊN (characters prop, luôn có sẵn, không phụ thuộc góc camera/bảng che hay
                    không) — bấm vào tên là toggle có/không trong nhóm, không cần bấm vào mô hình 3D nữa.
                    Vẫn giữ nguyên nhánh multiSelectModeRef trong handlePointerDown (không xoá) để bấm
                    thẳng vào nhân vật NẾU nó đang lọt ra ngoài vùng bị bảng che vẫn hoạt động, chỉ không
                    còn là cách DUY NHẤT nữa. */}
                <p className="mb-1.5 text-[10px] leading-snug text-zinc-500">
                  {multiSelectedUrls.length === 0
                    ? "Bấm vào tên nhân vật bên dưới để thêm vào nhóm."
                    : `Đã chọn ${multiSelectedUrls.length} nhân vật — bấm lại 1 tên để bỏ khỏi nhóm. Gõ tên dáng NHÓM vào ô "Đặt tên dáng nhóm..." bên dưới (khác với ô "Đặt tên dáng..." ở trên, đó là ô lưu dáng của RIÊNG 1 nhân vật).`}
                </p>
                {characters.length === 0 ? (
                  <p className="mb-1.5 text-[10px] text-zinc-600">Chưa đặt nhân vật nào trong cảnh.</p>
                ) : (
                  <div className="mb-1.5 flex flex-wrap gap-1.5">
                    {characters.map((c) => {
                      const isSelected = multiSelectedUrls.includes(c.url);
                      return (
                        <button
                          key={c.url}
                          type="button"
                          onClick={() => {
                            const idx = multiSelectedUrlsRef.current.indexOf(c.url);
                            if (idx >= 0) multiSelectedUrlsRef.current.splice(idx, 1);
                            else multiSelectedUrlsRef.current.push(c.url);
                            setMultiSelectedUrls([...multiSelectedUrlsRef.current]);
                          }}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                            isSelected ? "bg-fuchsia-500 text-white" : "border border-zinc-600 text-zinc-300 hover:border-fuchsia-500"
                          }`}
                        >
                          {isSelected ? "✓ " : ""}
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="mb-1.5 flex gap-1.5">
                  <input
                    type="text"
                    value={groupPoseNameDraft}
                    onChange={(e) => setGroupPoseNameDraft(e.target.value)}
                    placeholder="Đặt tên dáng nhóm..."
                    className="min-w-0 flex-1 rounded-lg border border-zinc-600 bg-zinc-900/80 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-fuchsia-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!groupPoseNameDraft.trim() || multiSelectedUrls.length === 0}
                    title={
                      !groupPoseNameDraft.trim()
                        ? "Chưa nhập tên dáng nhóm ở ô bên trái"
                        : multiSelectedUrls.length === 0
                          ? "Chưa chọn nhân vật nào vào nhóm"
                          : undefined
                    }
                    onClick={() => {
                      const name = groupPoseNameDraft.trim();
                      const urls = [...multiSelectedUrlsRef.current];
                      const snapshots = saveGroupPoseAs(name);
                      if (snapshots) {
                        // SỬA (phản hồi thật user: "bấm lưu nhưng không lưu vào máy được" — dáng NHÓM trước
                        // đây chỉ lưu tạm trong bộ nhớ phiên làm việc (customPosesRef-style, mất khi tải lại
                        // trang), không tải file .json xuống máy như nút "Lưu dáng" 1 người đã làm — giờ làm
                        // GIỐNG HỆT cơ chế đó: ghép tên nhân vật theo ĐÚNG THỨ TỰ đã chọn (urls) với snapshot
                        // tương ứng rồi tải xuống 1 file .json chứa cả nhóm.
                        // SỬA (phản hồi thật user: "khi có 2 nhân vật không tải lên 3D được" — muốn bấm 1
                        // file dáng NHÓM lúc chưa có nhân vật nào cũng TỰ THÊM đúng từng người trong nhóm,
                        // giống hệt dáng 1 người — cần ghi thêm modelUrl của TỪNG thành viên (trước đây chỉ
                        // có characterName+bones, không đủ để biết nên thêm model nào).
                        const members = urls.map((url, i) => ({
                          characterName: characters.find((c) => c.url === url)?.name ?? url,
                          modelUrl: characters.find((c) => c.url === url)?.modelUrl ?? "/models/man.glb",
                          bones: snapshots[i],
                        }));
                        const blob = new Blob([JSON.stringify({ name, members }, null, 2)], { type: "application/json" });
                        const a = document.createElement("a");
                        a.href = URL.createObjectURL(blob);
                        a.download = `${name}.json`;
                        a.click();
                        URL.revokeObjectURL(a.href);
                        setGroupPoseNameDraft("");
                        setGroupPoseSavedFlash(true);
                        window.setTimeout(() => setGroupPoseSavedFlash(false), 1500);
                      }
                    }}
                    className="shrink-0 rounded-lg bg-fuchsia-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow hover:bg-fuchsia-500 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {groupPoseSavedFlash ? "✓ Đã lưu" : "Lưu"}
                  </button>
                </div>
                {groupPoseNames.length > 0 && (
                  <ul className="space-y-1.5">
                    {groupPoseNames.map((name) => (
                      <li key={name} className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/60 px-2 py-1 text-[11px] text-zinc-300">
                        <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => applyGroupPose(name)}>
                          <span className="truncate">{name}</span>
                        </button>
                        <button type="button" onClick={() => deleteGroupPose(name)} className="shrink-0 text-zinc-500 hover:text-red-400">
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {/* SỬA (phản hồi thật user: "vẫn không được, em xoá hẳn dòng chữ bên dưới đi xem được không" — đã
          thêm pointer-events-none nhưng user báo vẫn còn lỗi, nên xoá hẳn dòng chữ hướng dẫn này để loại
          trừ dứt điểm khả năng nó (hay bất kỳ phần còn sót nào liên quan) vẫn đang chặn click.) */}
    </div>
  );
});
