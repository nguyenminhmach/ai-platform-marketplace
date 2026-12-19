import type { EstimatedPose } from "./pose-types";

// Quy đổi 33 điểm khớp 3D (MediaPipe PoseLandmarker "world landmarks" — mét thật, gốc = giữa 2 hông)
// sang ĐÚNG format EstimatedPose (độ) mà applyEstimatedPose đã dùng sẵn — THAY cho việc hỏi vision LLM
// đoán góc bằng mắt (tốn tiền/mạng, chỉ làm được vài khung rời rạc). Toàn bộ dùng vector THẬT (dot/
// cross/atan2), đúng chủ trương "tính toán, không đoán" — xem feedback_calculate_dont_guess.
//
// GIẢ ĐỊNH CẦN KIỂM CHỨNG THỰC TẾ 1 LẦN (giống mọi trục camera/khớp khác trong file này đã từng phải
// chỉnh dấu sau 1 lần test): trục dọc thế giới thật (WORLD_UP) lấy xấp xỉ bằng trục Y của world
// landmarks (quy ước phổ biến của MediaPipe khi quay bằng camera tương đối ngang bằng, ống kính không
// nghiêng mạnh). Nếu lean/bend/raise ra SAI HƯỚNG so với video gốc, chỉ cần đảo dấu WORLD_UP.y bên dưới.
const WORLD_UP: V3 = { x: 0, y: -1, z: 0 };

export type V3 = { x: number; y: number; z: number };

function sub(a: V3, b: V3): V3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function add(a: V3, b: V3): V3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function scale(a: V3, s: number): V3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
function dot(a: V3, b: V3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function cross(a: V3, b: V3): V3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
function length(a: V3): number {
  return Math.sqrt(dot(a, a));
}
function normalize(a: V3): V3 {
  const len = length(a);
  return len > 1e-6 ? scale(a, 1 / len) : { x: 0, y: 0, z: 0 };
}
function mid(a: V3, b: V3): V3 {
  return scale(add(a, b), 0.5);
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
const toDeg = (rad: number) => (rad * 180) / Math.PI;

// Bỏ thành phần của v dọc theo trục đơn vị u (chiếu v lên mặt phẳng vuông góc u), rồi chuẩn hoá —
// dùng để tính trục ngang (lateral)/trước-sau (forward) của thân người sao cho LUÔN vuông góc WORLD_UP,
// không phụ thuộc bodyUp (nếu lấy từ bodyUp sẽ tự triệt tiêu lean/bend, vì bodyUp chính là cái cần đo).
function rejectAndNormalize(v: V3, u: V3): V3 {
  return normalize(sub(v, scale(u, dot(v, u))));
}

// Góc CÓ DẤU quay quanh trục `axis` (đơn vị) để đi từ v1 sang v2 (atan2 của thành phần vuông góc/song
// song) — dùng cho spine.twist/neck.twist (xoay vai so với hông quanh trục cột sống).
function signedAngleAround(v1: V3, v2: V3, axis: V3): number {
  return Math.atan2(dot(cross(v1, v2), axis), dot(v1, v2));
}

const LM = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
  leftEar: 7,
  rightEar: 8,
  // THÊM (phản hồi thật user: "nhân vật mình châu có khớp cỏ chân đúng không" — xác nhận ĐÚNG: khớp cổ
  // chân trước giờ CHƯA được điều khiển, bàn chân chỉ "dính cứng" theo ống chân y hệt bind-pose, không tự
  // gập — xem buildLimbIK/setLimbAnglePose, effectorBone chỉ dùng đọc VỊ TRÍ chưa bao giờ set quaternion).
  // MediaPipe PoseLandmarker CÓ sẵn điểm "foot_index" (mũi bàn chân, index 31/32) — trước giờ bỏ qua,
  // dùng thêm để đo hướng bàn chân (ankle→mũi chân) tương tự cách đo ống chân (knee→ankle).
  leftFootIndex: 31,
  rightFootIndex: 32,
};

// SỬA (lỗi thật user phát hiện: so ảnh gốc "chạy, 2 tay buông dọc thân" với kết quả 3D "2 tay dang
// ngang hệt T-pose" — sai nghiêm trọng) — root cause: công thức CŨ dùng atan2(thành_phần, dot(limbVec,
// restDir)) cho CẢ raise lẫn outward, chia chung 1 mẫu số "dot(limbVec,restDir)" — khi limbVec lệch XA
// restDir (vd tay buông THẲNG XUỐNG trong khi restDir=ngang sang ngang kiểu T-pose, lệch hẳn 90°), mẫu
// số này tiến về 0, khiến atan2 cho kết quả THẤT THƯỜNG (nhiễu số học nhỏ cũng đẩy ra góc cực đoan) —
// đúng kiểu lỗi "chia cho gần 0" kinh điển. Thay bằng phân rã CỰC (polar decomposition) ỔN ĐỊNH MỌI LÚC:
// - angleFromRest (0..180°, qua acos — LUÔN xác định rõ ràng, không chia cho gì cả) đo độ lệch TOÀN PHẦN
//   so với tư thế nghỉ, bất kể lệch bao xa.
// - azimuth (qua atan2 của 2 thành phần raise/outward THẬT — không liên quan restDir) đo HƯỚNG lệch.
// - raise = angleFromRest*cos(azimuth), outward = angleFromRest*sin(azimuth) — phân bổ lại độ lệch vào
//   đúng 2 trục, không bao giờ "nổ số" dù lệch 90° hay 180° so với tư thế nghỉ.
function limbRaiseOutward(limbVec: V3, restDir: V3, raiseAxis: V3, outwardAxis: V3) {
  const angleFromRest = Math.acos(clamp(dot(limbVec, restDir), -1, 1));
  const azimuth = Math.atan2(dot(limbVec, outwardAxis), dot(limbVec, raiseAxis));
  // THÊM (phản hồi thật user: "khi mà có quá bao nhiêu độ thì cẳng tay/cánh tay dựng sai" — xác nhận: dùng
  // raise/outward (đã clamp, có thể MẤT dấu/độ lớn thật) để dựng lại qua 2 PHÉP XOAY TUẦN TỰ (Routward*
  // Rraise hay Rtwist*Rbend) là công thức kiểu Euler-angle, KHÔNG tương đương 1 phép xoay duy nhất khi góc
  // lớn — xuất THÊM angleFromRest/azimuth THÔ (chưa clamp, chưa mã hoá qua raise/outward) để nơi gọi có thể
  // dựng lại bằng ĐÚNG 1 phép xoay duy nhất (xem setLimbAnglePose) — không đổi gì ở raiseRad/outwardRad cũ,
  // chỉ xuất thêm, không phá hành vi nơi gọi cũ chưa cần dùng 2 trường mới này.
  return {
    raiseRad: angleFromRest * Math.cos(azimuth),
    outwardRad: angleFromRest * Math.sin(azimuth),
    angleFromRest,
    azimuth,
  };
}

// THÊM (tính năng "click điểm khớp trên ảnh 2D + độ sâu" — cách thay thế AI đoán góc tay, đáng tin cậy
// hơn vì vị trí 2D do NGƯỜI THẬT click chính xác, chỉ còn độ sâu là ước lượng) — tách riêng phần tính
// armAngles (dùng CHUNG lateral/forward suy ra từ 2 vai) ra khỏi landmarksToEstimatedPose để dùng lại
// được cho route mới (route đó chỉ có 6 điểm vai/khuỷu/cổ tay, không có đủ hip/knee/ankle/ear để gọi
// landmarksToEstimatedPose nguyên bản) — KHÔNG đổi công thức, chỉ tách hàm, landmarksToEstimatedPose bên
// dưới vẫn gọi lại ĐÚNG hàm này nên luồng video/MediaPipe hiện tại không đổi hành vi gì cả.
// THÊM (phản hồi thật user: "ảnh 2D là hình nhân vật quay nghiêng nhưng lúc nào dựng cũng chính diện" —
// phát hiện lỗ hổng thật: không có trường nào biểu diễn hướng TOÀN THÂN so với camera — spine.twist chỉ
// là vai xoay so với CHÍNH hông của họ, không phải cả người xoay so với người xem) — "bodyYaw": góc CÓ
// DẤU quay quanh WORLD_UP để đưa F0 (hướng "mặt hướng thẳng vào camera" GIẢ ĐỊNH) tới `forward` (hướng
// ngực thật đang quay tới) — DÙNG LẠI đúng signedAngleAround đã verify cho spine.twist/neck.twist, không
// chế công thức mới.
// ĐÃ KIỂM CHỨNG THỰC TẾ (test trực tiếp qua MediaPipe với nhiều ảnh chụp chính diện thật — F0=(0,0,-1)
// ban đầu cho yaw ~170-180° dù người RÕ RÀNG đang nhìn thẳng vào camera, tức sai dấu hoàn toàn; đổi sang
// F0=(0,0,1) cho yaw ~0-17° đúng như kỳ vọng cho ảnh chính diện) — F0=(0,0,1) là hướng "từ người tới
// camera" đúng trong hệ trục world landmarks của MediaPipe.
const CAMERA_FACING_REF: V3 = { x: 0, y: 0, z: 1 };

export function bodyYawFromShoulders(leftShoulder: V3, rightShoulder: V3): number {
  const lateral = rejectAndNormalize(sub(rightShoulder, leftShoulder), WORLD_UP);
  const forward = normalize(cross(lateral, WORLD_UP));
  return toDeg(signedAngleAround(CAMERA_FACING_REF, forward, WORLD_UP));
}

// THÊM (phản hồi thật user: "ảnh có chân hay tay che khuất sẽ bị đoán sai, có cách nào khắc phục không"
// — MediaPipe THỰC RA đã tự tính sẵn "visibility" (0..1, độ tin cậy điểm khớp đó có thật sự NHÌN THẤY
// được trong ảnh hay chỉ đang NGOẠI SUY theo pose người thường gặp) cho MỌI điểm khớp, nhưng code trước
// giờ đọc landmarks chỉ lấy x/y/z, bỏ qua hẳn field này — không có cách "sửa" được việc model đoán sai
// khi bị che (bản chất occlusion không có thông tin thật để dùng), nhưng CÓ THỂ cảnh báo đúng lúc nào kết
// quả không đáng tin, để user biết tay/chân nào nên dùng "Click khớp" thủ công thay vì tin theo tự động).
export type LandmarkWithVisibility = V3 & { visibility?: number };

export function computeLimbVisibility(lm: LandmarkWithVisibility[]): {
  armLeft: number;
  armRight: number;
  legLeft: number;
  legRight: number;
} {
  const vis = (i: number) => lm[i]?.visibility ?? 1;
  const minOf = (...idxs: number[]) => Math.min(...idxs.map(vis));
  return {
    armLeft: minOf(LM.leftShoulder, LM.leftElbow, LM.leftWrist),
    armRight: minOf(LM.rightShoulder, LM.rightElbow, LM.rightWrist),
    legLeft: minOf(LM.leftHip, LM.leftKnee, LM.leftAnkle),
    legRight: minOf(LM.rightHip, LM.rightKnee, LM.rightAnkle),
  };
}

export function armsFromShoulderElbowWrist(
  leftShoulder: V3,
  rightShoulder: V3,
  leftElbow: V3,
  leftWrist: V3,
  rightElbow: V3,
  rightWrist: V3
): { armLeft: EstimatedPose["armLeft"]; armRight: EstimatedPose["armRight"] } {
  // Trục ngang (trái-phải) của THÂN — vuông góc WORLD_UP, lấy từ đường vai (ổn định hơn đường hông khi
  // người đang bước đi/xoay hông) — ĐÚNG công thức landmarksToEstimatedPose dùng, không suy diễn mới.
  const lateral = rejectAndNormalize(sub(rightShoulder, leftShoulder), WORLD_UP);
  const forward = normalize(cross(lateral, WORLD_UP));

  function armAngles(shoulder: V3, elbow: V3, wrist: V3, side: 1 | -1) {
    const upperArm = normalize(sub(elbow, shoulder));
    const restDir = scale(lateral, side); // side=+1 (phải): nghỉ ngang sang phải; -1 (trái): sang trái
    // SỬA (lỗi dấu thật phát hiện cùng lượt sửa limbRaiseOutward): WORLD_UP ĐÃ LÀ hướng "lên" thật (đã
    // xác nhận qua bodyUp/spine — người đứng thẳng có bodyUp trùng WORLD_UP), nên trục "nâng lên cao"
    // phải DÙNG THẲNG WORLD_UP, KHÔNG đảo dấu — bản cũ `scale(WORLD_UP,-1)` vô tình trỏ xuống DƯỚI, ngược
    // hẳn ý "nâng lên cao" trong tên biến.
    const {
      raiseRad,
      outwardRad,
      angleFromRest: upperAngleFromRest,
      azimuth: upperAzimuth,
    } = limbRaiseOutward(upperArm, restDir, WORLD_UP, forward);
    // SỬA (lỗi thật user phát hiện qua ảnh "chàng trai cầm hoa sau lưng": bàn tay trái vẫn thấp hơn hẳn
    // mông dù đã sửa TWIST_AXIS ở rig — đo RIÊNG dot hướng vươn (bỏ qua roll) mới lộ: công thức CŨ dùng
    // THẲNG forward/WORLD_UP (trục THÂN NGƯỜI cố định) để đo azimuth của cẳng tay — khi upperArm (restDir
    // của phép đo) KHÔNG gần vuông góc forward/WORLD_UP (đúng lúc raise lớn, tay gần dọc WORLD_UP — chính
    // là ảnh "tay giấu sau lưng"/"chàng trai"), phép đo bị MÉO (shear): limbRaiseOutward lấy dot(limbVec,
    // axis) làm toạ độ trực tiếp mà KHÔNG trực giao hoá axis so với restDir trước — khi axis lệch xa vuông
    // góc, 2 toạ độ đo được không còn độc lập/vuông góc thật, khiến KHÔNG trục cố định nào ở bước dựng lại
    // (rig) tái tạo đúng được, dù đã quét rất kỹ (trần chỉ ~0.67 cho dot hướng vươn, xem sweep-twist-*.mjs
    // ở scratchpad). Fix TẠI GỐC: TRỰC GIAO HOÁ forward/WORLD_UP so với upperArm TRƯỚC khi đo azimuth —
    // dùng lại ĐÚNG rejectAndNormalize đã có sẵn (cùng hàm dùng cho lateral/forward của thân), loại hẳn
    // shear — verify lại bằng CẢ 3 ground-truth (2 ảnh cũ + ảnh "chàng trai" mới): dot hướng vươn tăng từ
    // trần ~0.67 lên tối thiểu ~0.72, có điểm lên tới ~0.99 (so sánh ĐẦY ĐỦ ở sweep-twist-direction.mjs/
    // test-orthogonalized-full.mjs) — xem thêm TWIST_AXIS đã đổi tương ứng ở setLimbAnglePose.
    const forwardOrtho = rejectAndNormalize(forward, upperArm);
    const upOrtho = normalize(cross(upperArm, forwardOrtho));
    const forearm = normalize(sub(wrist, elbow));
    // SỬA (lỗi thật user phát hiện qua ảnh đi bộ/tay-trong-túi: "tay phải quoặt ra đằng sau" — hoàn toàn
    // duỗi thẳng thay vì gập vào hông — xác nhận D:\tay phải.json KHỚP 100% với code (không phải bản đã
    // sửa tay), nghĩa là lỗi nằm NGAY TRONG công thức, không phải do đọc sai dữ liệu). LƯỢT SỬA trước (bỏ
    // Q-matrix, dùng limbRaiseOutward(forearm,upperArm,WORLD_UP,forward) qua BEND_AXIS=(0,0,sideSign)/
    // TWIST_AXIS=(0,1,0) — CÙNG trục RAISE_AXIS/kiểu cũ): verify lại bằng CẢ 2 ground-truth đã có
    // (D:\hinh thủ.json tay giấu sau lưng + D:\quỳ.json quỳ gối, 4 điểm dữ liệu tay trái/phải × 2 ảnh) —
    // quét toàn bộ cặp trục X/Y/Z (sweep-arm-axis-pairs-full.mjs) phát hiện TRẦN CHUNG tối đa của cặp trục
    // cũ chỉ ~0.66-0.70 (giống hệt cách chân từng bị giới hạn) — cặp trục ĐÚNG là BEND_AXIS=(1,0,0)/
    // TWIST_AXIS=(0,0,1) — KHÔNG CÒN sideSign ở cả 2 — nâng trần chung lên ~0.956. Công thức khớp trần đó
    // (derive-arm-formula-newaxis.mjs): ĐỔI thứ tự trục truyền vào limbRaiseOutward thành (forward,
    // WORLD_UP) thay vì (WORLD_UP,forward), hệ số CỐ ĐỊNH bend=-1/twist=+1 (KHÔNG cần nhân side nữa, khác
    // hẳn chân) — verify 4 điểm dữ liệu thật: 0.79/0.98/0.90/0.97 (so với 0.62-0.80 trước đó, có điểm tệ
    // chỉ 0.023 tuỳ tổ hợp dấu cũ).
    const {
      raiseRad: bendRadRaw,
      outwardRad: twistRadRaw,
      angleFromRest: lowerAngleFromRest,
      azimuth: lowerAzimuth,
    } = limbRaiseOutward(forearm, upperArm, forwardOrtho, upOrtho);
    return {
      // SỬA (lỗi thật phát hiện cùng lượt này, đọc applyEstimatedPose ở LocationPositionStage3D.tsx):
      // armLeft/armRight.raise trong EstimatedPose được ĐỊNH NGHĨA GẤP ĐÔI góc xoay thật (180 trong JSON
      // = 90° thật từ ngang lên thẳng đứng — xem comment "raise ĐỘ trong khuôn JSON = GẤP ĐÔI góc xoay
      // thật" ngay tại applyEstimatedPose) — raiseRad ở đây là góc THẬT (vd 90° cho tay giơ thẳng lên),
      // phải NHÂN ĐÔI trước khi xuất ra mới khớp đúng quy ước, nếu không tay sẽ chỉ giơ được NỬA mức cần.
      // SỬA (lỗi thật user phát hiện: tay buông dọc thân khi chạy bộ bị ra "giơ cao") — thang đo CŨ kẹp
      // về [0,180] không có chỗ cho "tay buông THẤP hơn T-pose" (raiseRad âm, vd tay buông thẳng xuống
      // cho raiseRad=-90°), ép mọi giá trị âm về 0 (T-pose) rồi cộng nhiễu số học gây outward thất thường
      // (xem ghi chú limbRaiseOutward phía trên). Mở rộng kẹp xuống -180 (khớp đúng thang đo mới của
      // EstimatedPose.armLeft/armRight.raise, xem ai-pose-estimate/route.ts) — raiseRad âm giờ ra ĐÚNG
      // số âm tương ứng, không còn bị ép về 0 nữa.
      raise: clamp(toDeg(raiseRad) * 2, -180, 180),
      outward: clamp(toDeg(outwardRad), 0, 90),
      elbowBend: clamp(-toDeg(bendRadRaw), -150, 150),
      twist: clamp(toDeg(twistRadRaw), -180, 180),
      // THÊM (phản hồi thật user: "khi mà có quá bao nhiêu độ thì tay dựng sai" — xác nhận: raise/outward/
      // elbowBend/twist ở trên đều bị CLAMP + GẤP ĐÔI/mã hoá cho tương thích luồng cũ, MẤT dấu/độ lớn thật
      // khi góc lớn — thêm 2 CẶP (angleFromRest,azimuth) THÔ (độ, không clamp, không mã hoá) cho CẢ cánh
      // tay trên lẫn cẳng tay, để setLimbAnglePose dựng lại bằng 1 PHÉP XOAY DUY NHẤT (không qua 2 phép xoay
      // tuần tự kiểu Euler-angle nữa) khi có đủ dữ liệu — CHỈ có ở luồng toạ độ 3D thật (SAM3D/MediaPipe),
      // luồng AI đoán góc bằng mắt (ai-pose-estimate) không có, luôn undefined, rơi về công thức cũ.
      upperAngleFromRestDeg: toDeg(upperAngleFromRest),
      upperAzimuthDeg: toDeg(upperAzimuth),
      lowerAngleFromRestDeg: toDeg(lowerAngleFromRest),
      lowerAzimuthDeg: toDeg(lowerAzimuth),
      // THÊM (cần cho setLimbAnglePose dựng lại cẳng tay bằng 1 phép xoay duy nhất — trực giao hoá
      // forward so với hướng cánh tay trên THẬT ngay tại nhân vật, cùng kỹ thuật đã dùng để ĐO ở trên).
      forward,
    };
  }

  return {
    armLeft: armAngles(leftShoulder, leftElbow, leftWrist, -1),
    armRight: armAngles(rightShoulder, rightElbow, rightWrist, 1),
  };
}

// THÊM (tích hợp thử nghiệm SAM 3D Body — nguồn thứ 3 ngoài MediaPipe) — tách khỏi mảng + index cố định
// kiểu MediaPipe (`LM`) sang nhận 1 object có TÊN khớp, vì SAM 3D Body (qua fal.ai) trả keypoint theo
// TÊN CHUỖI ("left-shoulder", "right-wrist", ...) ở VỊ TRÍ KHÁC HẲN trong mảng 70 điểm (đã xác minh thật
// qua test-sam3d-body.mjs: left-wrist index 62, right-wrist index 41 — hoàn toàn không theo thứ tự
// MediaPipe) — dùng CHUNG 1 bộ công thức hình học (đã verify kỹ qua MediaPipe) cho CẢ 2 nguồn, thay vì
// viết lại toán học, chỉ cần build đúng object tên khớp từ bất kỳ nguồn nào.
export type NamedJoints = {
  leftShoulder: V3;
  rightShoulder: V3;
  leftElbow: V3;
  rightElbow: V3;
  leftWrist: V3;
  rightWrist: V3;
  leftHip: V3;
  rightHip: V3;
  leftKnee: V3;
  rightKnee: V3;
  leftAnkle: V3;
  rightAnkle: V3;
  leftEar: V3;
  rightEar: V3;
  // THÊM (khớp cổ chân) — optional vì chỉ MediaPipe (có điểm foot_index sẵn) cung cấp được; nguồn nào
  // thiếu thì legAngles() bỏ qua, footBend/footTwist về 0 (y hệt hành vi cũ, không đổi gì khi thiếu dữ liệu).
  leftFootIndex?: V3;
  rightFootIndex?: V3;
};

// Adapter CHO RIÊNG luồng MediaPipe cũ (mảng 33 điểm + index cố định `LM`) — giữ hành vi hiện tại không
// đổi 1 bit, chỉ đổi lớp gọi: ThreeDBuilderClient.tsx giờ gọi qua adapter này rồi mới vào
// landmarksToEstimatedPose, thay vì truyền thẳng mảng.
export function mediaPipeLandmarksToNamedJoints(lm: V3[]): NamedJoints {
  return {
    leftShoulder: lm[LM.leftShoulder],
    rightShoulder: lm[LM.rightShoulder],
    leftElbow: lm[LM.leftElbow],
    rightElbow: lm[LM.rightElbow],
    leftWrist: lm[LM.leftWrist],
    rightWrist: lm[LM.rightWrist],
    leftHip: lm[LM.leftHip],
    rightHip: lm[LM.rightHip],
    leftKnee: lm[LM.leftKnee],
    rightKnee: lm[LM.rightKnee],
    leftAnkle: lm[LM.leftAnkle],
    rightAnkle: lm[LM.rightAnkle],
    leftEar: lm[LM.leftEar],
    rightEar: lm[LM.rightEar],
    leftFootIndex: lm[LM.leftFootIndex],
    rightFootIndex: lm[LM.rightFootIndex],
  };
}

export function landmarksToEstimatedPose(joints: NamedJoints): EstimatedPose {
  const {
    leftShoulder,
    rightShoulder,
    leftElbow,
    rightElbow,
    leftWrist,
    rightWrist,
    leftHip,
    rightHip,
    leftKnee,
    rightKnee,
    leftAnkle,
    rightAnkle,
    leftEar,
    rightEar,
  } = joints;

  const hipMid = mid(leftHip, rightHip);
  const shoulderMid = mid(leftShoulder, rightShoulder);
  const bodyUp = normalize(sub(shoulderMid, hipMid));
  const bodyDown = scale(WORLD_UP, -1); // hướng "xuống" thật (chân đứng thẳng trỏ về hướng này)

  // Trục ngang (trái-phải)/trước-sau của THÂN — vuông góc WORLD_UP, lấy từ đường vai (ổn định hơn
  // đường hông khi người đang bước đi/xoay hông).
  const lateral = rejectAndNormalize(sub(rightShoulder, leftShoulder), WORLD_UP);
  const forward = normalize(cross(lateral, WORLD_UP));
  const hipLateral = rejectAndNormalize(sub(rightHip, leftHip), WORLD_UP);

  const spineLeanRad = Math.asin(clamp(dot(bodyUp, lateral), -1, 1));
  const spineBendRad = Math.asin(clamp(dot(bodyUp, forward), -1, 1));
  const spineTwistRad = signedAngleAround(hipLateral, lateral, WORLD_UP);

  const earMid = mid(leftEar, rightEar);
  const headUp = normalize(sub(earMid, shoulderMid));
  const earLateral = rejectAndNormalize(sub(rightEar, leftEar), WORLD_UP);
  const neckLeanRad = Math.asin(clamp(dot(headUp, lateral), -1, 1));
  const neckBendRad = Math.asin(clamp(dot(headUp, forward), -1, 1));
  const neckTwistRad = signedAngleAround(lateral, earLateral, WORLD_UP);

  const { armLeft, armRight } = armsFromShoulderElbowWrist(
    leftShoulder,
    rightShoulder,
    leftElbow,
    leftWrist,
    rightElbow,
    rightWrist
  );

  function legAngles(hip: V3, knee: V3, ankle: V3, footIndex: V3 | undefined, side: 1 | -1) {
    const thigh = normalize(sub(knee, hip));
    const outAxis = scale(lateral, side); // chân doãng ra ngoài thân (trái: -lateral, phải: +lateral)
    const { raiseRad, outwardRad } = limbRaiseOutward(thigh, bodyDown, forward, outAxis);
    const shin = normalize(sub(ankle, knee));
    // SỬA (lỗi thật user phát hiện qua quan sát trực tiếp dáng quỳ: "ống chân đang quay lên, đáng lẽ phải
    // quay xuống mới chạm đất" — xác nhận bằng D:\quỳ.json: kneeBend KHÔNG âm + twist=0 cố định (công thức
    // cũ) cho chân PHẢI dot chỉ ~0.16). LƯỢT SỬA 1 (đã BỎ — chỉ đạt ~0.85-0.86, user phát hiện tiếp vẫn còn
    // lệch hướng qua ảnh thật "ống chân trái quay sang phải"): dùng limbRaiseOutward(shin,thigh,forward,
    // outAxis) áp qua BEND_AXIS=(sideSign,0,0)/TWIST_AXIS=(0,1,0) (CÙNG trục với RAISE_AXIS/kiểu cũ) — quét
    // kỹ mới phát hiện TRẦN tối đa của chính cặp trục đó chỉ ~0.85-0.87 (không phải do chọn sai GIÁ TRỊ bend/
    // twist, mà do chọn sai TRỤC) — quét toàn bộ cặp trục X/Y/Z tìm ra BEND_AXIS=(0,1,0)/TWIST_AXIS=(1,0,0)
    // (hoán đổi X↔Y so với bản cũ, bỏ hẳn sideSign khỏi BEND_AXIS) cho trần tối đa ~0.996-0.999 (gần tuyệt
    // đối) cho CẢ 2 chân — xem sweep-leg-axis-pairs.mjs. Công thức khớp trần đó: ĐỔI THỨ TỰ 2 trục truyền
    // vào limbRaiseOutward (outAxis/forward thay vì forward/outAxis) + hệ số bend=-side, twist=-1 (side=
    // tham số hàm này, NGƯỢC sideSign rig — xem ghi chú legAngles gốc; LƯU Ý: lần đầu viết nhầm thành
    // "+side" — copy nguyên hệ số cũ từ TRỤC CŨ mà quên re-derive cho TRỤC MỚI, verify browser lộ ra ngay
    // dot tụt xuống 0.69/0.75 — recheck-leg-newaxis-sign.mjs xác nhận lại đúng hệ số là "-side") — verify
    // D:\quỳ.json: chân trái 0.86→0.96, chân phải 0.86→0.96 (cả 2 đều vượt xa mốc cũ, gần sát trần lý thuyết).
    const { raiseRad: bendRadRaw, outwardRad: twistRadRaw } = limbRaiseOutward(shin, thigh, outAxis, forward);
    // THÊM (phản hồi thật user: "nhân vật mình châu có khớp cỏ chân đúng không" — xác nhận đúng, chưa làm —
    // user đồng ý làm thêm) — đo hướng bàn chân (ankle→mũi chân, footIndex) SO VỚI ống chân, cùng kỹ thuật
    // limbRaiseOutward đã dùng cho khuỷu tay/đầu gối. KHÁC knee (không trực giao hoá trục tham chiếu so với
    // thigh — vẫn đạt dot cao vì thigh test thực tế chưa lệch xa vuông góc outAxis/forward): ở đây CHỦ ĐỘNG
    // trực giao hoá outAxis/forward so với SHIN trước khi đo — vì ống chân (tham chiếu của bàn chân) có thể
    // gập rất sâu (kneeBend tới ±150°), rủi ro lệch xa vuông góc với outAxis/forward CAO HƠN hẳn trường hợp
    // thigh (chỉ lệch theo raise, tối đa ~120°) — đúng kiểu lỗi "shear" đã xác nhận thật cho cẳng tay (khi
    // upperArm raise lớn) nên chủ động phòng trước thay vì đợi lỗi thật mới sửa.
    let footBend = 0;
    let footTwist = 0;
    if (footIndex) {
      const footDir = normalize(sub(footIndex, ankle));
      const outAxisOrtho = rejectAndNormalize(outAxis, shin);
      const forwardOrtho = normalize(cross(shin, outAxisOrtho));
      const { raiseRad: footBendRaw, outwardRad: footTwistRaw } = limbRaiseOutward(footDir, shin, outAxisOrtho, forwardOrtho);
      // Biên độ cổ chân thật (dorsiflexion/plantarflexion + lật trong/ngoài) hẹp hơn hẳn đầu gối — kẹp chặt
      // hơn (so ±150°/±180° của kneeBend/twist) để tránh góc đo nhiễu (occlusion bàn chân trong ảnh) tạo dáng
      // phi thực tế. CHƯA có ground-truth độc lập để verify dấu/trục — xem ghi chú ở setLimbAnglePose, cần
      // test trực quan thật, có thể cần chỉnh lại dấu/trục sau khi user phản hồi.
      footBend = clamp(-side * toDeg(footBendRaw), -50, 30);
      footTwist = clamp(-toDeg(footTwistRaw), -30, 30);
    }
    return {
      raise: clamp(toDeg(raiseRad), 0, 120),
      outward: clamp(toDeg(outwardRad), 0, 45),
      kneeBend: clamp(-side * toDeg(bendRadRaw), -150, 150),
      // SỬA (lỗi thật phát hiện lúc verify trục mới: twist cần tới ~106° cho dáng quỳ này, bị kẹp cứng ở
      // ±90° — phá nát kết quả tốt vừa tìm được — nới kẹp lên ±180 giống kneeBend, không còn lý do giữ ±90
      // (giới hạn đó vốn copy từ thang đo twist CŨ của tay trong luồng AI đoán góc bằng mắt, không áp dụng
      // cho công thức tính thật này).
      twist: clamp(-toDeg(twistRadRaw), -180, 180),
      footBend,
      footTwist,
    };
  }

  return {
    spine: {
      lean: clamp(toDeg(spineLeanRad), -45, 45),
      bend: clamp(toDeg(spineBendRad), -90, 90),
      twist: clamp(toDeg(spineTwistRad), -60, 60),
    },
    neck: {
      lean: clamp(toDeg(neckLeanRad), -45, 45),
      bend: clamp(toDeg(neckBendRad), -60, 60),
      twist: clamp(toDeg(neckTwistRad), -80, 80),
    },
    armLeft,
    armRight,
    legLeft: legAngles(leftHip, leftKnee, leftAnkle, joints.leftFootIndex, -1),
    legRight: legAngles(rightHip, rightKnee, rightAnkle, joints.rightFootIndex, 1),
  };
}
