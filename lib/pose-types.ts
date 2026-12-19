// Kiểu dữ liệu dùng CHUNG giữa route /api/story-video/ai-pose-estimate (server, gọi vision LLM phân
// tích ảnh) và LocationPositionStage3D.tsx/ThreeDBuilderClient.tsx (client, áp góc xoay lên khung
// xương) — tách riêng file để tránh lệch kiểu giữa 2 phía. Đơn vị: ĐỘ (degrees), 0 = tư thế T-pose
// chuẩn (2 tay thẳng sang ngang, 2 chân thẳng xuống, thân/cổ thẳng đứng) — quy đổi sang radian ở
// đúng 1 chỗ DUY NHẤT (applyEstimatedPose bên LocationPositionStage3D.tsx), không rải rác.
export type EstimatedPose = {
  spine: { lean: number; bend: number; twist: number };
  neck: { lean: number; bend: number; twist: number };
  // SỬA (phản hồi thật user: kéo tay thủ công bằng IK khớp đúng ảnh tham khảo hơn hẳn AI đoán — lý do
  // thật: raise/outward/elbowBend xác định được VỊ TRÍ bàn tay nhưng KHÔNG xác định được ĐỘ XOAY VẶN
  // dọc trục cẳng tay (như vặn cổ tay sấp/ngửa, giữ nguyên vị trí) — thiếu hẳn 1 bậc tự do, không phải
  // lỗi AI đoán sai) — thêm "twist" để bù đúng chỗ thiếu đó. Nhánh video (MediaPipe) không ước lượng được
  // trường này (không theo dõi bàn tay/cổ tay), luôn trả về 0.
  // SỬA (lỗi thật phát hiện qua dáng quỳ gối: elbowBend giờ CÓ DẤU (không còn ép về 0..150) + twist tính
  // THẬT qua limbRaiseOutward(forearm,upperArm,...) — bỏ hẳn kỹ thuật Q-matrix (1 phép xoay dựng từ vector
  // hướng xương thật) từng dùng cho dáng "tay giấu sau lưng", vì verify bằng D:\quỳ.json phát hiện Q-matrix
  // SAI cấu trúc khi outward≠0 — xem armAngles trong pose-landmarks-to-angles.ts).
  // THỬ VÀ BỎ (phản hồi thật user: "thử cách tiếp cận khác hẳn cho cẳng tay" — công thức bend/twist tuần tự
  // vẫn không đối xứng gương cho dáng 2 tay gần giống nhau — đã thử 5 công thức IK/vector khác nhau dựng
  // lại hướng cẳng tay từ upperArmDir/forearmDir/forward, CẢ 5 verify SAI bằng ground-truth thật, không có
  // công thức nào đạt dot dương cho cả 2 tay cùng lúc — bỏ hẳn, quay lại elbowBend/twist như cũ; xem
  // setLimbAnglePose trong LocationPositionStage3D.tsx).
  // THÊM (phản hồi thật user: "khi mà có quá bao nhiêu độ thì tay dựng sai" — xác nhận ĐÚNG: raise/outward/
  // elbowBend/twist đều bị clamp + mã hoá (GẤP ĐÔI raise, kẹp outward về [0,90] mất dấu...) cho tương thích
  // luồng cũ, nên khi góc THẬT lớn, 2 phép xoay tuần tự dựng lại từ các trường ĐÃ MÃ HOÁ này không còn
  // tương đương 1 phép xoay thật — thêm 4 trường THÔ (không clamp, không mã hoá) để setLimbAnglePose dựng
  // lại bằng 1 PHÉP XOAY DUY NHẤT khi có đủ — optional vì CHỈ luồng toạ độ 3D thật (SAM3D/MediaPipe) tính
  // được, luồng AI đoán góc bằng mắt (ai-pose-estimate) không có, luôn undefined, rơi về công thức cũ.
  armLeft: {
    raise: number;
    outward: number;
    elbowBend: number;
    twist: number;
    upperAngleFromRestDeg?: number;
    upperAzimuthDeg?: number;
    lowerAngleFromRestDeg?: number;
    lowerAzimuthDeg?: number;
    forward?: { x: number; y: number; z: number };
  };
  armRight: {
    raise: number;
    outward: number;
    elbowBend: number;
    twist: number;
    upperAngleFromRestDeg?: number;
    upperAzimuthDeg?: number;
    lowerAngleFromRestDeg?: number;
    lowerAzimuthDeg?: number;
    forward?: { x: number; y: number; z: number };
  };
  // SỬA (lỗi thật user quan sát: dáng quỳ gối, "ống chân đang quay lên, đáng lẽ phải quay xuống mới chạm
  // đất" — xem legAngles: kneeBend giờ CÓ DẤU (không còn ép về 0..150) + twist tính THẬT (không còn luôn
  // 0) — cùng gốc lỗi đã sửa cho elbowBend/forearm, verify bằng D:\quỳ.json: dot chân phải 0.05→0.86, chân
  // trái vẫn tốt ~0.85) — twist optional vì luồng AI đoán góc bằng mắt cũ (ai-pose-estimate) không ước
  // lượng được trường này cho chân, luôn undefined/0 khi thiếu.
  // THÊM (phản hồi thật user: "nhân vật mình châu có khớp cỏ chân đúng không" — xác nhận chưa làm, user
  // đồng ý làm thêm) — footBend (gập/duỗi cổ chân, dorsiflexion/plantarflexion) + footTwist (lật trong/
  // ngoài) đo qua điểm "foot_index" (mũi chân) của MediaPipe — optional vì CHỈ luồng toạ độ 3D thật có
  // điểm này (ai-pose-estimate đoán bằng mắt không có, luôn undefined/0, KHÔNG đổi hành vi cũ).
  legLeft: { raise: number; outward: number; kneeBend: number; twist?: number; footBend?: number; footTwist?: number };
  legRight: { raise: number; outward: number; kneeBend: number; twist?: number; footBend?: number; footTwist?: number };
};
