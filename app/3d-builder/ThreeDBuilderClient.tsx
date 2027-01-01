"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { uploadImageDirect, uploadFileDirect, resizeImageFile } from "@/lib/upload-direct";
import type { EstimatedPose } from "@/lib/pose-types";
import {
  landmarksToEstimatedPose,
  bodyYawFromShoulders,
  computeLimbVisibility,
  mediaPipeLandmarksToNamedJoints,
} from "@/lib/pose-landmarks-to-angles";
import {
  LocationPositionStage3D,
  type PositionedCharacter,
  type LocationPositionStage3DHandle,
  type CameraTransformInfo,
  type PathTransformInfo,
  EXPORT_CURRENT_VIEW_ID,
} from "@/components/LocationPositionStage3D";
import { LightSphereModal, type LightSettings } from "@/components/story-video/LightSphereModal";
import { MotionThumbnail } from "@/components/MotionThumbnail";

// Trang "3D Builder" — công cụ dàn cảnh 3D ĐỘC LẬP (không phụ thuộc luồng "Video từ ý tưởng"), tham
// khảo bố cục TopView Film Studio khách gửi: trái = công cụ (Characters...), giữa = khung 3D, phải =
// thông số (Camera preview/3D Scene/Background/Global lighting/Display), dưới = thanh prompt/timeline
// (placeholder, chưa làm — xem kế hoạch đã lưu). Tái dùng tối đa phần 3D đã có: LocationPositionStage3D
// (dựng khối 3D + đặt/kéo nhân vật), LightSphereModal (chỉnh ánh sáng), pipeline "Dựng khối 3D" (depth +
// ground mask qua /api/story-video/location-blockout) — không viết lại logic 3D/Fal.ai nào từ đầu.

type LeftTab = "objects" | "characters" | "pose-library" | "props" | "cameras" | "camera-moves" | "motions";

// SỬA (phản hồi thật user: gửi ảnh khoanh đỏ sidebar trái, "cho nút thư viện dáng nằm ngay dưới nút
// Character, nút này luôn hiện không cần chọn nhân vật xuất hiện trong lưới 3D mới hiện lên") — thêm mục
// "Thư viện dáng" NGAY DƯỚI "Characters" trong danh sách tab sidebar trái, LUÔN hiện như mọi tab khác
// (Objects/Props/Cameras/...), khác hẳn trước đây khi nó chỉ là 1 sub-tab ẩn bên trong panel riêng của 1
// nhân vật đang chọn.
const LEFT_TABS: { key: LeftTab; label: string; icon: string }[] = [
  { key: "objects", label: "Objects", icon: "◇" },
  { key: "characters", label: "Characters", icon: "☺" },
  { key: "pose-library", label: "Thư viện dáng", icon: "🧍" },
  { key: "props", label: "Props", icon: "⚑" },
  { key: "cameras", label: "Cameras", icon: "⌘" },
  { key: "camera-moves", label: "Camera moves", icon: "▶" },
  { key: "motions", label: "Motions", icon: "✦" },
];

// SỬA (phản hồi thật user: "khi bấm vào character anh muốn hiện ra các hình thế này" — ảnh mẫu TopView
// 4 dáng người khác hẳn nhau) — 4 model .glb RIÊNG, tải từ Mixamo (Adobe, miễn phí, cần đăng nhập) rồi
// xuất qua Blender (giảm texture còn tối đa 1024px + nén Draco, xem scratchpad/fbx_to_glb_compressed.py
// — mỗi file từ ~55MB xuống còn 2.7-6.9MB). Đặt trong public/models/{female,man-adult,youth,child}.glb
// (man.glb GỐC giữ nguyên, không đụng — chỗ khác (LightSphereModal, Story Video) vẫn dùng đúng file đó).
// SỬA (phản hồi thật user: "anh tải về 2 xbot nam và nữ trưởng thành, em tải lên 2 xbot trưởng thành này
// làm nhân vật — xbot nữ để nguyên, giảm kích thước xbot nam xuống làm thanh niên, giảm thêm nữa làm trẻ
// em — 4 hình kia em bỏ đi" — thay hẳn 4 model Mixamo cũ (female/man-adult/youth/child.glb, bỏ hẳn, xem
// dọn dẹp cuối phiên) bằng đúng 2 model Mixamo chuẩn "X Bot" (nam)/"Y Bot" (nữ), convert .fbx -> .glb nén
// Draco qua Blender headless (cùng script scratchpad/fbx_to_glb_compressed.py). "Nữ" dùng Y Bot nguyên
// scale=1; "Nam" dùng X Bot nguyên scale=1; "Thanh niên"/"Trẻ em" dùng LẠI ĐÚNG model X Bot nhưng đặt
// scale KHỞI ĐẦU nhỏ dần (0.85/0.6, xác nhận qua chat) — tái dùng field `scaleX/Y/Z` có sẵn ở
// PositionedCharacter (vốn làm cho panel Transform > Scale) làm ĐIỂM XUẤT PHÁT khi thêm nhân vật mới,
// khách vẫn chỉnh lại được bình thường qua panel sau khi đã thêm vào cảnh.
// SỬA (phản hồi thật user: trang bị vòng lặp "Maximum update depth exceeded" ngay khi khung 3D hiện ra)
// — LocationPositionStage3D.tsx có prop `testPoints` mặc định `= []`, tạo MẢNG MỚI mỗi lần gọi; nơi gọi
// nào không truyền testPoints sẽ khiến effect phụ thuộc vào nó (deps [testPoints, ...]) chạy lại MỖI lần
// re-render (vì "[] !== []" theo tham chiếu), rồi effect đó tự forceRerender -> lặp vô hạn.
// VideoTuYTuongClient.tsx tránh được lỗi này vì luôn truyền testPoints={testPoints} (mảng state ổn định
// tham chiếu) — "3D Builder" trước đây KHÔNG truyền gì cả nên dính lỗi. Định nghĩa 1 mảng rỗng CỐ ĐỊNH ở
// module-level (không phải default param) để tham chiếu không đổi giữa các lần render.
const NO_TEST_POINTS: { x: number; y: number }[] = [];

type CharacterPreset = {
  key: string;
  label: string;
  color: string;
  modelUrl: string;
  thumbUrl?: string;
  scale?: number;
  // SỬA (phản hồi thật user: "tạo Props") — true cho PROP_PRESETS (đồ vật, không phải nhân vật) — xem
  // ghi chú đầy đủ ở PositionedCharacter.rawScale (LocationPositionStage3D.tsx): đồ vật KHÔNG được tự
  // động co giãn theo chiều cao người lớn, giữ nguyên tỉ lệ mét thật của model gốc.
  rawScale?: boolean;
};

// SỬA (phản hồi thật user: "tạo Props" — xác nhận qua chat muốn em tự tìm model miễn phí) — 8 model nội
// thất từ bộ "Furniture Pack" (Quaternius, Public Domain/CC0, poly.pizza/bundle/Furniture-Pack-pgvx8Zkq8v)
// — model gốc tạo theo đúng đơn vị MÉT THẬT, nên `scale` ở đây là hệ số quy đổi mét -> world unit của
// cảnh (khớp đúng tỉ lệ characterHeightUnits=1.0 ≈ người cao 1.8m thật → hệ số ≈ 1/1.8 ≈ 0.55, cùng 1 hệ
// số cho cả 8 món vì cùng chung 1 bộ, đã tạo nhất quán tỉ lệ với nhau). `rawScale: true` tắt hẳn việc tự
// co-giãn-theo-chiều-cao (chỉ đúng cho nhân vật, xem CHARACTER_PRESETS) — xem PositionedCharacter.rawScale.
// SỬA LẦN 2 (phản hồi thật user: "đưa hình vào" — 8 thẻ đang chỉ hiện icon mặt cười chung) — render ảnh
// thật qua Blender headless (toàn bộ vật thể, góc 3/4 chéo trên, nền trong suốt — xem
// scratchpad/render_prop_thumb.py, khác bust-shot của nhân vật vì đồ vật không có "đầu" để canh khung).
const PROP_PRESETS: CharacterPreset[] = [
  { key: "prop-chair", label: "Ghế", color: "#f59e0b", modelUrl: "/models/props/chair.glb", thumbUrl: "/models-thumbs/props/chair.png", scale: 0.55, rawScale: true },
  { key: "prop-table", label: "Bàn", color: "#84cc16", modelUrl: "/models/props/table.glb", thumbUrl: "/models-thumbs/props/table.png", scale: 0.55, rawScale: true },
  { key: "prop-sofa", label: "Sofa", color: "#06b6d4", modelUrl: "/models/props/sofa.glb", thumbUrl: "/models-thumbs/props/sofa.png", scale: 0.55, rawScale: true },
  { key: "prop-bed", label: "Giường", color: "#ec4899", modelUrl: "/models/props/bed.glb", thumbUrl: "/models-thumbs/props/bed.png", scale: 0.55, rawScale: true },
  { key: "prop-desk", label: "Bàn làm việc", color: "#8b5cf6", modelUrl: "/models/props/desk.glb", thumbUrl: "/models-thumbs/props/desk.png", scale: 0.55, rawScale: true },
  { key: "prop-bookcase", label: "Kệ sách", color: "#f97316", modelUrl: "/models/props/bookcase.glb", thumbUrl: "/models-thumbs/props/bookcase.png", scale: 0.55, rawScale: true },
  { key: "prop-closet", label: "Tủ quần áo", color: "#10b981", modelUrl: "/models/props/closet.glb", thumbUrl: "/models-thumbs/props/closet.png", scale: 0.55, rawScale: true },
  { key: "prop-door", label: "Cửa", color: "#64748b", modelUrl: "/models/props/door.glb", thumbUrl: "/models-thumbs/props/door.png", scale: 0.55, rawScale: true },
  // SỬA (phản hồi thật user: "em tìm web nào có props xe cộ miễn phí mình cập nhật thêm" — "có") — 6 model
  // xe từ "Car Kit" (Kenney.nl, CC0 — xem https://kenney.nl/assets/car-kit, không cần ghi nguồn nhưng vẫn
  // credit Kenney theo đúng tinh thần đã làm với "Quaternius" ở Furniture Pack phía trên). Model đã GỘP
  // SẴN bánh xe làm con (xem log import Blender: "wheel-front-right/body/wheel-back-left/..."), không cần
  // lắp ráp thêm. Cùng scale 0.55 với Furniture Pack — đo bounding box thật qua Blender headless
  // (inspect_vehicle.py) ra sedan cao 1.3 đơn vị gốc, nhân 0.55 ≈ 0.715 world unit (~80% chiều cao người
  // 1.0 world unit = người cao 1.8m thật) — tỉ lệ hợp lý cho nóc xe sedan so với người đứng cạnh.
  { key: "prop-vehicle-sedan", label: "Xe hơi", color: "#ea580c", modelUrl: "/models/props/vehicle-sedan.glb", thumbUrl: "/models-thumbs/props/vehicle-sedan.png", scale: 0.55, rawScale: true },
  { key: "prop-vehicle-suv", label: "SUV", color: "#15803d", modelUrl: "/models/props/vehicle-suv.glb", thumbUrl: "/models-thumbs/props/vehicle-suv.png", scale: 0.55, rawScale: true },
  { key: "prop-vehicle-truck", label: "Xe bán tải", color: "#16a34a", modelUrl: "/models/props/vehicle-truck.glb", thumbUrl: "/models-thumbs/props/vehicle-truck.png", scale: 0.55, rawScale: true },
  { key: "prop-vehicle-van", label: "Xe van", color: "#3b82f6", modelUrl: "/models/props/vehicle-van.glb", thumbUrl: "/models-thumbs/props/vehicle-van.png", scale: 0.55, rawScale: true },
  { key: "prop-vehicle-police", label: "Xe cảnh sát", color: "#475569", modelUrl: "/models/props/vehicle-police.glb", thumbUrl: "/models-thumbs/props/vehicle-police.png", scale: 0.55, rawScale: true },
  { key: "prop-vehicle-ambulance", label: "Xe cứu thương", color: "#dc2626", modelUrl: "/models/props/vehicle-ambulance.glb", thumbUrl: "/models-thumbs/props/vehicle-ambulance.png", scale: 0.55, rawScale: true },
  // SỬA (phản hồi thật user: "xe moto" — "Car Kit" không có xe máy, lấy từ "Starter Kit Racing" (cũng
  // Kenney.nl, CC0 — github.com/KenneyNL/Starter-Kit-Racing, xem README "3D Models & sounds (CC0
  // licensed)") — cùng quy trình nhúng texture + render thumbnail như 6 xe trên, cùng scale 0.55 (bounding
  // box đo được tương đương các xe kia, ~1.27 đơn vị cao).
  { key: "prop-vehicle-motorcycle", label: "Xe moto", color: "#059669", modelUrl: "/models/props/vehicle-motorcycle.glb", thumbUrl: "/models-thumbs/props/vehicle-motorcycle.png", scale: 0.55, rawScale: true },
  // THÊM (phản hồi thật user: "có cách nào gắn cho nhân vật đeo túi được không" — xác nhận cần vật thể 3D
  // thật gắn vào xương, không phải AI chỉnh ảnh tĩnh) — model "Purse" by jeremy (poly.pizza, Creative
  // Commons Attribution — ghi nguồn đây dù không bắt buộc, theo đúng tinh thần đã làm với Quaternius/
  // Kenney ở trên). Đơn vị gốc KHÔNG theo mét thật rõ ràng (khác hẳn Furniture Pack đã đo sẵn) — ĐO THẬT
  // (debugGetPropWorldInfo) phát hiện scale 0.55 (copy nhầm từ Furniture Pack) cho world height 5.49 đơn
  // vị — GẤP ~14 LẦN chiều cao nhân vật (characterHeightUnits=1.6)! Model gốc cao 9.98 đơn vị riêng (đo
  // qua Box3 trên bounding box thật của mesh, không đoán) — tính lại: muốn túi+dây đeo cao ước
  // ~25% chiều cao người (~0.4 world unit, hợp lý cho dây đeo chéo thật từ vai xuống hông) thì
  // scale = 0.4/9.98 ≈ 0.04. Vẫn cần chỉnh lại qua slider sau khi gắn nếu nhìn chưa đúng tỉ lệ (hệ số
  // trên là TÍNH TOÁN có cơ sở, không phải đoán mò, nhưng "đẹp mắt" cuối cùng vẫn cần mắt người quyết).
  // Chưa có thumbnail riêng (chưa cài Blender headless để tự render như các prop khác) — tạm dùng fallback
  // icon chung (xem renderAddItemsPanel, preset.thumbUrl undefined).
  { key: "prop-bag-crossbody", label: "Túi đeo chéo", color: "#eab308", modelUrl: "/models/props/bag-crossbody.glb", scale: 0.04, rawScale: true },
];

// SỬA (phản hồi thật user, gửi ảnh mẫu panel "Cameras": "khi bấm vào nút camera sẽ xổ ra các chức năng
// đó" — xác nhận qua chat: bấm tab "Cameras" ở sidebar trái xổ ra đúng danh sách góc máy quay này, giống
// hệt cách tab Characters/Props đang hiển thị) — mỗi preset là 1 góc camera quen thuộc trong quay phim,
// đặt THẲNG vào camera xem trước (orbit quanh tâm cảnh) qua stageRef.setCameraView (xem
// LocationPositionStage3DHandle) — azimuth/pitch tính bằng ĐỘ ở đây cho dễ đọc, đổi sang radian lúc gọi.
// "Current view" không đổi gì — giữ nguyên góc đang xem, chỉ là 1 mục xác nhận "đây là góc tuỳ chỉnh của
// anh", không có azimuth/pitch/distance (null = bỏ qua, xem CameraPreset + handleApplyCamera).
// SỬA (phản hồi thật user, gửi ảnh mẫu grid 7 preset mới: "45° high angle"/"Low angle"/"Low wide"/
// "Over the shoulder" x2/"Bird's-eye"/"Dutch angle") — thêm rollDeg TUỲ CHỌN (undefined/0 = mọi preset cũ
// không đổi gì) cho riêng "Dutch angle" — góc nghiêng quanh trục ngắm, xem setCameraView/updateCamera ở
// LocationPositionStage3D.tsx. "Low angle"/"Low wide" dùng pitchDeg=10 (SÀN tối thiểu đang cho phép, xem
// MIN_PITCH ở setCameraView) — công thức orbit hiện tại LUÔN đặt camera orbit QUANH điểm neo nên không có
// pitch ÂM thật (camera "chui xuống dưới" nhân vật), pitch thấp nhất + khoảng cách gần là xấp xỉ gần nhất
// cho hiệu ứng "máy quay sát đất, hơi ngước lên" mà không phá vỡ giới hạn an toàn đã có.
type CameraPreset = {
  key: string;
  label: string;
  azimuthDeg: number | null;
  pitchDeg: number | null;
  distance: number | null;
  rollDeg?: number;
};
// SỬA (phản hồi thật user: "rút ngắn khoảng cách lại", rồi "thêm nữa" x3) — giảm distance của MỌI preset
// 4 LẦN liên tiếp (không có công thức/tiêu chuẩn quay phim thật đứng sau — thuần áng chừng theo cảm quan,
// xem phản hồi đã giải thích với user) — lần này hạ cả SÀN tối thiểu bên setCameraView (1.2 -> 0.8) để các
// preset vốn đã chạm trần cũ (close-up, low angle, over the shoulder...) áp sát nhân vật hơn nữa.
// SỬA LẦN 2 (lỗi thật phát hiện qua ảnh user chụp: "Side close camera phải thẳng hàng với nhân vật" —
// camera nổi cao hẳn lên so với điểm nhắm) — các góc máy NGANG TẦM MẮT bình thường (Front/Side/Back/Over
// the shoulder/Dutch angle) đổi pitchDeg: 0 (THẲNG HÀNG thật sự, không còn bị đẩy lên — sàn pitch tối
// thiểu bên setCameraView cũng đã hạ xuống ÂM để 0 không còn bị ép lên 10° như trước). Riêng "Low angle"/
// "Low wide" đổi sang pitch ÂM (-15°) — giờ có thể đặt camera THẬT SỰ THẤP HƠN điểm nhắm (nhìn ngước lên),
// đúng bản chất góc thấp thay vì chỉ xấp xỉ gần ngang như trước.
const CAMERA_PRESETS: CameraPreset[] = [
  { key: "current", label: "Current view", azimuthDeg: null, pitchDeg: null, distance: null },
  { key: "front-medium", label: "Front medium", azimuthDeg: 0, pitchDeg: 0, distance: 2 },
  { key: "front-closeup", label: "Front close-up", azimuthDeg: 0, pitchDeg: 0, distance: 1 },
  { key: "front-wide", label: "Front wide", azimuthDeg: 0, pitchDeg: 0, distance: 3 },
  { key: "side-follow", label: "Side follow", azimuthDeg: 90, pitchDeg: 0, distance: 2 },
  { key: "side-close", label: "Side close", azimuthDeg: 90, pitchDeg: 0, distance: 1 },
  { key: "back-medium", label: "Back medium", azimuthDeg: 180, pitchDeg: 0, distance: 2 },
  { key: "top-wide", label: "Top wide", azimuthDeg: 0, pitchDeg: 80, distance: 2.7 },
  { key: "high-angle-45", label: "45° high angle", azimuthDeg: 25, pitchDeg: 45, distance: 1.9 },
  { key: "low-angle", label: "Low angle", azimuthDeg: 0, pitchDeg: -15, distance: 1 },
  { key: "low-wide", label: "Low wide", azimuthDeg: 0, pitchDeg: -15, distance: 2 },
  { key: "ots-left", label: "Over the shoulder (trái)", azimuthDeg: 150, pitchDeg: 0, distance: 1 },
  { key: "ots-right", label: "Over the shoulder (phải)", azimuthDeg: 210, pitchDeg: 0, distance: 1 },
  { key: "birds-eye", label: "Bird's-eye", azimuthDeg: 0, pitchDeg: 85, distance: 2.7 },
  { key: "dutch-angle", label: "Dutch angle", azimuthDeg: 20, pitchDeg: 0, distance: 1.7, rollDeg: 18 },
];

// SỬA (phản hồi thật user, gửi ảnh mẫu tab "Camera moves": Static shot/Tilt up/Tilt down/Pan left/Pan
// right/Crane up/Crane down + thêm Dolly in cho đủ 8 — xác nhận qua AskUserQuestion: muốn camera THẬT SỰ
// chuyển động sống trong khung 3D, không chỉ gắn nhãn) — mỗi preset chỉ cần `key` (khớp đúng case trong
// LocationPositionStage3D.tsx playCameraMove) + label hiển thị, không có số đo riêng (toàn bộ góc/khoảng
// cách di chuyển đã định nghĩa CỐ ĐỊNH bên trong playCameraMove, giữ nhất quán 1 nơi duy nhất).
type CameraMovePreset = { key: string; label: string };
const CAMERA_MOVE_PRESETS: CameraMovePreset[] = [
  { key: "static", label: "Static shot" },
  { key: "tilt-up", label: "Tilt up" },
  { key: "tilt-down", label: "Tilt down" },
  { key: "pan-left", label: "Pan left" },
  { key: "pan-right", label: "Pan right" },
  { key: "crane-up", label: "Crane up" },
  { key: "crane-down", label: "Crane down" },
  { key: "dolly-in", label: "Dolly in" },
];

// SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: dropdown chọn model "GPT/Claude/Qwen 3.8 Flash" cạnh
// thanh prompt — xác nhận "có" muốn thêm) — danh sách model THẬT đã dùng chỗ khác trong chính dự án này
// (xem lib/ai-router.ts/lib/story-video.ts — "google/gemini-3-flash-preview" là model MẶC ĐỊNH route
// ai-scene-plan đang dùng, "openai/gpt-5.1"/"anthropic/claude-sonnet-4.6" dùng cho các tác vụ khác đã xác
// nhận hoạt động), KHÔNG bịa ID model mới chưa kiểm chứng (API route validate lại đúng danh sách này,
// khách không tự gõ được model string tuỳ ý qua request).
const SCENE_PROMPT_MODELS = [
  { id: "google/gemini-3-flash-preview", label: "Gemini Flash" },
  { id: "openai/gpt-5.1", label: "GPT-5.1" },
  { id: "anthropic/claude-sonnet-4.6", label: "Claude Sonnet" },
] as const;

// SỬA (phản hồi thật user: "ô nhân vật bên trái sao không có hình đại diện" — lúc đầu chưa có ảnh dựng
// sẵn cho X Bot/Y Bot, 4 thẻ rơi về icon-người-chung + màu riêng) — đã render ảnh thật qua Blender
// headless (bust-shot, nền trong suốt, canh khung GIỐNG HỆT style 4 ảnh Mixamo cũ — xem
// scratchpad/render_character_thumb.py), ortho_scale camera chia theo `scale` của từng preset nên 3 thẻ
// dùng chung 1 model (Nam/Thanh niên/Trẻ em) hiện NHỎ DẦN đúng tỉ lệ ngay trong ảnh preview, không còn 3
// thẻ trông giống hệt nhau dù khác scale.
// SỬA LẦN 2 (phản hồi thật user: "em nhầm nhân vật nam thành nữ rồi" — xem ảnh thumbnail xác nhận) —
// file "xbot-female.glb" (convert từ Y Bot.fbx) thật ra đúng dáng NAM, còn "xbot-male.glb" (convert từ X
// Bot.fbx) mới đúng dáng NỮ — tên file bị đặt NGƯỢC ngay từ lúc convert (đoán nhầm theo tên file Mixamo
// "X Bot"/"Y Bot", không kiểm tra lại dáng người thật). Đổi lại: "Nữ" trỏ sang file xbot-male.glb, "Nam"
// trỏ sang xbot-female.glb — GIỮ NGUYÊN tên file vật lý (đổi tên file dễ nhầm lẫn thêm lần nữa, chỉ cần
// preset trỏ đúng là đủ). "Thanh niên"/"Trẻ em" đổi theo để khớp ĐÚNG dáng "Nam" (đã render lại 2 ảnh
// thumbnail từ xbot-female.glb cho khớp).
const CHARACTER_PRESETS: CharacterPreset[] = [
  { key: "xbot-female", label: "Nam", color: "#60a5fa", modelUrl: "/models/xbot-female.glb", thumbUrl: "/models-thumbs/xbot-female.png" },
  { key: "xbot-male", label: "Nữ", color: "#f472b6", modelUrl: "/models/xbot-male.glb", thumbUrl: "/models-thumbs/xbot-male.png" },
  {
    key: "xbot-youth",
    label: "Thanh niên",
    color: "#34d399",
    modelUrl: "/models/xbot-female.glb",
    scale: 0.85,
    thumbUrl: "/models-thumbs/xbot-youth.png",
  },
  {
    key: "xbot-child",
    label: "Trẻ em",
    color: "#fbbf24",
    modelUrl: "/models/xbot-female.glb",
    scale: 0.6,
    thumbUrl: "/models-thumbs/xbot-child.png",
  },
];

// Màu lần lượt gán cho các model admin thêm thêm qua app/admin/character-models/page.tsx (không có màu
// riêng như preset Mixamo) — xoay vòng cho dễ phân biệt từng người khi đặt nhiều cùng lúc trong cảnh.
const CUSTOM_MODEL_COLORS = ["#a78bfa", "#fb923c", "#22d3ee", "#f87171", "#4ade80"];

// SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview/Properties/Transform" kiểu TopView) — toạ độ
// world/radian/scale THẬT của nhân vật đang chọn, báo ngược từ LocationPositionStage3D qua
// onCharacterTransform (xem prop đó) mỗi khi kéo gizmo hoặc dựng lại mannequin — panel Transform đọc
// thẳng từ đây để luôn hiện đúng số live, không cần tự quy đổi lại từ x/y chuẩn hoá 0..1.
type CharacterTransform = {
  worldX: number;
  worldY: number;
  worldZ: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  // SỬA (phản hồi thật user, "Facing: Path/Original") — xem ghi chú đầy đủ ở CameraTransformInfo.pathFacing
  // (LocationPositionStage3D.tsx).
  pathFacing: "path" | "original";
  // SỬA (phản hồi thật user, "gắn cố định lên path") — xem ghi chú đầy đủ ở CameraTransformInfo.pathLocked
  // (LocationPositionStage3D.tsx).
  pathLocked: boolean;
};

// SỬA (phản hồi thật user, gửi ảnh mẫu panel đồ vật: bảng màu nhanh 9 ô tròn cạnh ô color picker) — màu
// tint bấm nhanh, không cần tự mở color picker — vẫn gọi chung `onCharacterTint`/`handleCharacterTint`
// (field tintColor có sẵn), chỉ là lối tắt UI, không thêm field dữ liệu mới nào.
const TINT_PRESETS = ["#ec4899", "#ef4444", "#f97316", "#eab308", "#84cc16", "#14b8a6", "#3b82f6", "#8b5cf6", "#64748b"];

// Ô nhập số dùng chung cho cả 9 trường Position/Rotation/Scale trong panel Transform — SỬA (tránh giật/
// nhảy số khi đang gõ): dùng key={value...} để input chỉ "reset" hiển thị khi giá trị THẬT sự đổi từ bên
// ngoài (sau khi kéo gizmo hoặc sau khi field khác commit), còn trong lúc đang gõ dở (value chưa đổi vì
// chỉ commit lúc blur/Enter) input giữ nguyên text đang gõ, không bị ép quay lại số cũ giữa chừng.
// SỬA (phản hồi thật user: "chưa hiện tên trục" — thêm `axis` (X/Y/Z), hiện như 1 nhãn xám NHỎ đè bên
// trong góc trái ô nhập, chữ số lùi sang phải nhường chỗ — khớp đúng kiểu hiển thị "X 0 / Y 0 / Z 0"
// trong ảnh mẫu, để không phải đoán cột nào là trục nào.
function TransformNumberField({
  value,
  onCommit,
  axis,
  step = 1,
}: {
  value: number;
  onCommit: (v: number) => void;
  axis: "X" | "Y" | "Z";
  step?: number;
}) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[10px] font-medium text-zinc-500">{axis}</span>
      <input
        key={value.toFixed(3)}
        type="number"
        step={step}
        defaultValue={Number(value.toFixed(3))}
        onBlur={(e) => {
          const v = parseFloat(e.target.value);
          if (!Number.isNaN(v)) onCommit(v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className="w-full rounded border border-zinc-700 bg-zinc-900 py-1 pl-4 pr-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
      />
    </div>
  );
}

export default function ThreeDBuilderClient() {
  const { user } = useAuth();
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<LeftTab>("characters");

  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null);
  const [depthImageUrl, setDepthImageUrl] = useState<string | null>(null);
  const [groundMaskUrl, setGroundMaskUrl] = useState<string | null>(null);
  const [horizonY, setHorizonY] = useState(0.5);
  const [buildingBlockout, setBuildingBlockout] = useState(false);
  const [bgError, setBgError] = useState<string | null>(null);
  // THÊM (phản hồi thật user: "kiểm tra thời gian đính kèm ảnh bối cảnh lâu" — đo thật log server, upload
  // chỉ mất ~1-2s, KHÔNG thật sự chậm, nhưng handleBackgroundFile không hề hiện báo hiệu đang tải nào (cố
  // ý bỏ overlay "Đang dựng khối 3D..." trước đây vì đó dành riêng cho SAM-3, xem comment ở
  // handleBackgroundFile) — khoảng trống 1-2s không có phản hồi gì khiến trông như bị treo. Thêm cờ nhẹ
  // RIÊNG cho đúng bước tải ảnh lên (khác hẳn buildingBlockout), chỉ đổi 1 dòng chữ nhỏ, không phải
  // overlay to như "Đang dựng khối 3D".
  const [bgUploading, setBgUploading] = useState(false);
  // SỬA (phản hồi thật user: "làm thêm nút 1 chọn vị trí") — modal xem trước ảnh 2D đã chọn, mở khi bấm
  // "Chọn vị trí" trong panel Background; khung 3D THẬT đã luôn hiện sẵn ở giữa trang (khác hẳn trang
  // "Video từ ý tưởng" vốn không có khung 3D thường trực, phải nhúng riêng 1 bản 3D vào trong modal) —
  // nên modal này chỉ cần phóng to ảnh 2D để đối chiếu, không nhúng thêm 1 bản LocationPositionStage3D
  // thứ 2 (trùng lặp, tốn tài nguyên GPU vô ích).
  const [sceneViewerOpen, setSceneViewerOpen] = useState(false);

  // SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: thanh prompt "Create a 3D scene from an uploaded
  // image" — xác nhận qua AskUserQuestion: AI phân tích ảnh + prompt để TỰ đặt nhân vật/camera, xem
  // handleScenePromptSubmit + app/api/story-video/ai-scene-plan/route.ts) — state riêng cho thanh prompt
  // dưới cùng, tách khỏi background chính (khách có thể đã có sẵn ảnh bối cảnh rồi, chỉ cần gõ prompt mà
  // không tải ảnh mới — dùng lại backgroundUrl hiện có trong trường hợp đó).
  const [scenePromptText, setScenePromptText] = useState("");
  const [scenePromptImageFile, setScenePromptImageFile] = useState<File | null>(null);
  // THÊM (phản hồi thật user: "đưa 1 đoạn video vào để AI tham khảo tạo đường đi của camera giống trong
  // video" — xác nhận "có") — video KHÔNG tự tải lên Storage (chỉ dùng 1 lần duy nhất cho đúng lượt gọi
  // AI này, không cần lưu lại lâu dài) — trích vài khung hình ngay trên trình duyệt (xem
  // extractVideoFrames) rồi gửi kèm "cameraRefFrames" cho ai-scene-plan.
  const [cameraRefVideoFile, setCameraRefVideoFile] = useState<File | null>(null);
  const [scenePromptModel, setScenePromptModel] = useState<string>(SCENE_PROMPT_MODELS[0].id);
  const [scenePromptLoading, setScenePromptLoading] = useState(false);
  const [scenePromptError, setScenePromptError] = useState<string | null>(null);
  // THÊM (phản hồi thật user: "...không xem lại được" — chuỗi camera AI vừa dựng (tiến vào/orbit/cut-to)
  // trước đây chạy xong là MẤT luôn, không có cách nào gọi lại đúng y hệt lần nữa) — lưu lại chuỗi (đã
  // resolve sẵn targetUrl thật) để nút "Xem lại" gọi lại playCameraSequenceWhenReady bất kỳ lúc nào, không
  // cần gõ lại prompt/gọi lại AI.
  type CameraStepClient = { type: string; targetUrl?: string; durationSeconds?: number; framing?: "full" | "upper" };
  const [lastCameraSequence, setLastCameraSequence] = useState<CameraStepClient[]>([]);
  // THÊM (phản hồi thật user: "làm thật chức năng Timeline" — track Transform của camera trước đây chỉ
  // vẽ 1 keyframe cứng, giả) — ghi lại ĐÚNG chuỗi camera vừa chạy thành 1 "dải" thật trên track Transform
  // của ĐÚNG camera đó (giống hệt cách track Motion hiện dải "Ngồi"), keyed theo cameraId — kéo playhead
  // qua dải này (xem seekSceneToTime) gọi stageRef.current?.setCameraSequenceAtTime để camera thật sự di
  // chuyển đúng quỹ đạo tại mốc giây đó, không animation, xác định (deterministic).
  type CameraSequenceRecord = {
    steps: CameraStepClient[];
    startPos: { x: number; y: number; z: number };
    startQuat: { x: number; y: number; z: number; w: number };
    start: number;
    end: number;
  };
  const [cameraSequenceByCam, setCameraSequenceByCam] = useState<Record<string, CameraSequenceRecord>>({});
  // THÊM (phản hồi thật user: "sao em không làm trên timeline để xem lại" — chuỗi dáng từ video chạy
  // xong trước đây KHÔNG hề ghi lại gì cả, mất luôn, không scrub lại được — khác hẳn camera đã có dải
  // "Camera move" từ trước) — ghi lại y hệt cách camera đã làm: 1 "dải" thật trên track Transform của
  // ĐÚNG nhân vật đó, kéo playhead qua sẽ gọi getPoseAtTime tính lại dáng tại đúng mốc giây — xem
  // registerPoseSequence + chỗ render track + seekSceneToTime.
  type PoseSequenceRecord = {
    keyframes: { t: number; angles: EstimatedPose; hipScreen?: { x: number; y: number }; depth?: number }[];
    start: number;
    end: number;
    baseX: number;
    baseY: number;
  };
  const [poseSequenceByChar, setPoseSequenceByChar] = useState<Record<string, PoseSequenceRecord>>({});
  // SỬA (phản hồi thật user, prompt điện ảnh thật: "thời gian chuyển động của camera là 20s nhưng camera
  // chỉ chuyển động có 8s" — AI/khách đã chỉ định rõ số giây riêng từng giai đoạn (vd "0-4 giây", "4-11
  // giây"...), nhưng trước đây hàm này LUÔN dùng mặc định cố định, bỏ qua hẳn con số thật đó) — ưu tiên
  // `durationSeconds` của CHÍNH bước đó nếu có, PHẢI khớp đúng getCameraStepDurationSec ở
  // LocationPositionStage3D.tsx (cùng quy tắc: orbit mặc định 5s, cut-to mặc định 0.3s, còn lại 2.4s =
  // CAMERA_MOVE_DURATION_MS/1000, chỉ dùng khi bước đó KHÔNG có durationSeconds riêng).
  function getCameraStepDurationSecClient(step: CameraStepClient): number {
    if (step.durationSeconds !== undefined) return step.durationSeconds;
    if (step.type === "orbit") return 5;
    if (step.type === "cut-to") return 0.3;
    return 2.4;
  }
  // Ghi 1 kết quả playCameraSequence[WhenReady] vừa chạy xong thành 1 "dải" thật trên track Timeline của
  // ĐÚNG camera đó — dùng chung cho cả lần "Tạo" đầu tiên lẫn mỗi lần bấm "Xem lại" (ghi đè lại record cũ
  // của CHÍNH camera đó nếu trùng id, không cộng dồn thêm dải mới mỗi lần replay).
  function registerCameraSequence(
    result: { cameraId: string; startPos: { x: number; y: number; z: number }; startQuat: { x: number; y: number; z: number; w: number } } | null,
    steps: CameraStepClient[]
  ) {
    if (!result) return;
    const totalDuration = steps.reduce((sum, s) => sum + getCameraStepDurationSecClient(s), 0);
    const start = timelineCurrentS;
    const end = start + totalDuration;
    setCameraSequenceByCam((prev) => ({
      ...prev,
      [result.cameraId]: { steps, startPos: result.startPos, startQuat: result.startQuat, start, end },
    }));
    // SỬA (phản hồi thật user, gửi ảnh khoanh đỏ ô "End": "nếu trong này đã chọn là 2s thì ô mũi tên đỏ
    // cũng sẽ tự động nhảy về 2s" — ô "End" (thước thời gian Timeline) trước đây hoàn toàn độc lập, không
    // tự khớp theo đúng độ dài chuỗi camera thật vừa tạo, luôn đứng yên ở giá trị cũ (mặc định 30s) dù
    // chuỗi vừa tạo chỉ dài 2s — tự cập nhật luôn thành đúng độ dài chuỗi vừa tạo (làm tròn lên số giây
    // nguyên gần nhất cho thước hiển thị gọn), để khung nhìn Timeline luôn khớp đúng nội dung thật.
    const newTimelineEndS = Math.max(1, Math.ceil(end));
    setTimelineEndS(newTimelineEndS);
    // SỬA (phản hồi thật user, gửi ảnh: "thanh Motion bị lấn ra ngoài" — thước Timeline co lại (vd 30s ->
    // 2s) nhưng khoảng Motion/Path của nhân vật ĐÃ ĐẶT TỪ TRƯỚC (lúc thước còn dài 30s, mặc định 8s) vẫn
    // giữ nguyên số giây cũ — vẽ theo % trên thước MỚI ngắn hơn hẳn nên tràn ra ngoài hẳn khung nhìn. Co
    // lại (clamp, không xoá hẳn) MỌI khoảng đang vượt quá thước mới, giữ nguyên "start", chỉ kéo "end" về
    // đúng giới hạn mới — không đụng tới khoảng nào vẫn còn nằm gọn trong thước mới.
    setMotionRangeByChar((prev) => {
      const next = { ...prev };
      for (const url in next) {
        if (next[url].end > newTimelineEndS) next[url] = { ...next[url], end: Math.max(next[url].start, newTimelineEndS) };
      }
      return next;
    });
    setPathRangeByChar((prev) => {
      const next = { ...prev };
      for (const url in next) {
        if (next[url].end > newTimelineEndS) next[url] = { ...next[url], end: Math.max(next[url].start, newTimelineEndS) };
      }
      return next;
    });
  }
  // SỬA (phản hồi thật user, khoanh đỏ 2 mũi tên trên/dưới khối prompt: "nhấn mũi tên bên dưới cho khối
  // viết prompt trôi xuống dưới cho đến đường kẻ màu trắng ngăn khối viết prompt với character... muốn
  // hiện hết như hiện tại thì nhấn mũi tên phần trên") — thu gọn CHỈ còn hàng chip (character/camera/
  // màu sắc/+/model/1080/16:9) + đường kẻ phân cách, ẩn hẳn ô viết prompt + cột toggle/Tạo bên phải.
  const [promptBarCollapsed, setPromptBarCollapsed] = useState(false);
  // SỬA (phản hồi thật user, gửi ảnh mẫu khung timeline topview.ai, khoanh đỏ cả khung: "nhấn vào play
  // thì ẩn ô viết prompt đi và hiện lên ô đã khoanh" — xác nhận qua AskUserQuestion: CHỈ làm GIAO DIỆN
  // khung timeline trước (chưa ghi/kéo keyframe thật — việc đó lớn hơn hẳn, làm sau nếu cần). Bấm icon
  // "Play animation" (xem chip thay thế "camera" phía trên) toggle hiện/ẩn khung này, thay chỗ ô viết
  // prompt — danh sách camera/nhân vật dùng THẬT `cameraList`/`characters` đã có sẵn, không bịa dữ liệu.
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelinePlaying, setTimelinePlaying] = useState(false);
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai gõ số vào ô "End" — 10, 3, 30 — thấy thước giây
  // kéo dài/ngắn lại ngay) — làm tính năng NÀY TRƯỚC trong số các ô timeline còn là giao diện tĩnh: "End"
  // giờ là input số thật, điều khiển tổng thời lượng timeline (TOTAL_S, dùng để vẽ thước giây + % vị trí
  // mọi pill/keyframe trong lưới bên dưới — xem IIFE dựng `tracks` ngay sau toolbar này). "Start"/Frame
  // rate/Zoom vẫn là UI tĩnh như cũ, chưa trong phạm vi lần này.
  const [timelineEndS, setTimelineEndS] = useState(30);
  // SỬA (phản hồi thật user, video mẫu topview.ai: "khi thanh trượt thời gian trượt qua thời gian chuyển
  // động nhân vật phải dừng" — kéo/bấm vào thước giây để scrub playhead tới 1 mốc giây bất kỳ, xem đúng
  // dáng nhân vật tại mốc đó, và nhân vật phải DỪNG hẳn (về dáng đứng mặc định) khi playhead ra khỏi
  // khoảng [start,end] của pill Motion — xem effect đồng bộ bên dưới + scrubTimelineTo/handleRulerPointerDown).
  const [timelineCurrentS, setTimelineCurrentS] = useState(0);
  // SỬA (phản hồi thật user, video mẫu topview.ai: bấm Play chạy playhead thật) — timelineEndSRef đọc fresh
  // trong tick() của requestAnimationFrame (closure dài hạn, không re-tạo mỗi lần timelineEndS đổi); 2 ref
  // còn lại quản lý vòng lặp rAF của handleToggleTimelinePlayback (id để huỷ lúc Pause/unmount, timestamp
  // frame trước để tính deltaS thật giữa 2 khung hình).
  const timelineEndSRef = useRef(timelineEndS);
  timelineEndSRef.current = timelineEndS;
  // SỬA (phát hiện lúc TEST THẬT trong Browser pane: requestAnimationFrame KHÔNG hề chạy — 0 lần gọi sau
  // 2 giây thực đo bằng script — vì rAF phụ thuộc chu kỳ compositor/vẽ khung hình thật của tab, một số môi
  // trường render tab nền/tự động hoá không tự kích hoạt chu kỳ đó nếu không có thao tác khiến trình duyệt
  // THẬT SỰ vẽ lại màn hình) — đổi hẳn sang setInterval, không phụ thuộc compositor, chạy đều đặn bất kể
  // tab có đang hiển thị/focus hay không — phù hợp hơn cho "đồng hồ scene" phải chạy liên tục.
  const timelinePlaybackIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timelineLastTsRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (timelinePlaybackIntervalRef.current !== null) clearInterval(timelinePlaybackIntervalRef.current);
    };
  }, []);

  const [characters, setCharacters] = useState<PositionedCharacter[]>([]);
  const nextCharIdRef = useRef(1);
  // SỬA (phản hồi thật user: "khi tạo dáng xong lưu thì 2 nhân vật đúng cách nhau, sau khi lưu và vào thư
  // viện dáng tải lên thì 2 nhân vật đè lên nhau" — addCharacter() tính offset dàn 2 bên dựa vào
  // `characters.length` (state), nhưng spawnCharacterAndApplyPose gọi addCharacter() LIÊN TIẾP nhiều lần
  // trong CÙNG 1 lần xử lý sự kiện (vòng lặp áp dáng nhóm) — setCharacters là bất đồng bộ/gộp đợt nên lần
  // gọi thứ 2 vẫn đọc `characters.length` CŨ (chưa thấy nhân vật vừa thêm ở lần gọi đầu), cả 2 cùng tính ra
  // offset 0 → đứng chồng lên nhau. Dùng 1 ref đếm riêng, tăng NGAY LẬP TỨC (đồng bộ) mỗi lần addCharacter
  // chạy, không phụ thuộc React state nên không bị tình trạng "đọc số cũ" này nữa.
  const addCharacterSpawnIndexRef = useRef(0);

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Properties/Transform" kiểu TopView: "bên phải màn hình
  // chưa có thông số của nhân vật") — trạng thái nhân vật ĐANG CHỌN, báo ngược từ LocationPositionStage3D
  // qua onCharacterSelect (component đó tự quản lý việc chọn/bỏ chọn nội bộ, trước giờ không lộ ra ngoài).
  // selectedCharacterUrlRef đi kèm state để tránh race-condition closure-cũ khi đọc trong
  // handleCharacterTransform (xem ghi chú ở đó) — pattern giống hệt các ref khác trong
  // LocationPositionStage3D.tsx (vd attachedCharacterUrlRef).
  const [selectedCharacterUrl, setSelectedCharacterUrl] = useState<string | null>(null);
  const selectedCharacterUrlRef = useRef<string | null>(null);
  const [selectedTransform, setSelectedTransform] = useState<CharacterTransform | null>(null);
  const [scaleLocked, setScaleLocked] = useState(true);
  const [renamingChar, setRenamingChar] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const selectedChar = characters.find((c) => c.url === selectedCharacterUrl) ?? null;
  // THÊM (phản hồi thật user: "có cách nào gắn cho nhân vật đeo túi được không" + "phải xoay theo nhân
  // vật" — xem attachPropToCharacter/LocationPositionStage3DHandle) — chọn xong (nhân vật + vị trí xương)
  // thì GẮN NGAY (gọi stageRef.current?.attachPropToCharacter), vị trí/góc xoay lệch lưu ở đây (React
  // state) để UI slider điều khiển trực tiếp — nguồn-sự-thật DUY NHẤT nằm ở LocationPositionStage3D
  // (propAttachmentsRef), state ở đây chỉ phản chiếu lại để hiện slider đúng giá trị hiện tại.
  // SỬA (lỗi thật phát hiện lúc test: vừa chọn nhân vật trong dropdown — CHƯA bấm "Gắn" — panel đã nhảy
  // sang giao diện "đã gắn" kèm slider, vì trước đây dùng CHUNG 1 state cho cả "đang chọn tạm trong
  // dropdown" lẫn "đã thật sự gắn") — tách riêng 2 state: propPendingTargetUrl (lựa chọn tạm trong
  // dropdown, CHƯA có hiệu lực) và propAttachedTargetUrl (đã THẬT SỰ gắn, phản chiếu đúng
  // propAttachmentsRef bên LocationPositionStage3D — nguồn-sự-thật duy nhất).
  const [propPendingTargetUrl, setPropPendingTargetUrl] = useState<string | null>(null);
  const [propAttachedTargetUrl, setPropAttachedTargetUrl] = useState<string | null>(null);
  const [propAttachBoneLabel, setPropAttachBoneLabel] = useState<string>("hips");
  const [propAttachOffsetPos, setPropAttachOffsetPos] = useState<[number, number, number]>([0.15, 0, 0.05]);
  const [propAttachOffsetRotDeg, setPropAttachOffsetRotDeg] = useState<[number, number, number]>([0, 0, 0]);
  // Đổi sang chọn đồ vật KHÁC (hoặc bỏ chọn) — đọc lại trạng thái gắn THẬT từ LocationPositionStage3D
  // (propAttachmentsRef là nguồn-sự-thật duy nhất) để UI hiện đúng (đã gắn hay chưa, vào nhân vật nào) —
  // tránh hiện sai (vd còn nhớ panel của đồ vật được chọn TRƯỚC ĐÓ).
  useEffect(() => {
    setPropPendingTargetUrl(null);
    if (!selectedCharacterUrl) {
      setPropAttachedTargetUrl(null);
      return;
    }
    const att = stageRef.current?.getPropAttachment(selectedCharacterUrl) ?? null;
    setPropAttachedTargetUrl(att?.characterUrl ?? null);
  }, [selectedCharacterUrl]);
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Apply to / Select target / Select from viewport"
  // của topview.ai — "hãy làm 2 cái này") — trạng thái path ĐANG CHỌN + nhân vật đang gán làm đích, báo
  // ngược từ LocationPositionStage3D qua onPathSelect/onPathTargetChange (cùng pattern selectedCharacterUrl
  // ở trên) — để dựng panel "Apply to" bên phải khi path được chọn.
  // SỬA (nhiều path) — selectedPathId (id | null) thay cho boolean pathSelected cũ (chỉ đủ phân biệt "có 1
  // path đang chọn hay không" khi toàn hệ thống chỉ có 1 path duy nhất) + pathList để vẽ sidebar "Paths đã
  // vẽ" (chọn/xoá từng path) — xem onPathListChange/selectPathById/deletePathById trong LocationPositionStage3D.
  const [selectedPathId, setSelectedPathId] = useState<string | null>(null);
  // SỬA (phản hồi thật user: "1 path cho phép gán nhiều đích cùng lúc") — thêm secondaryTargetUrls (danh
  // sách nhân vật/camera KHÁC cũng đi dọc path này, ngoài đích chính targetUrl) — xem
  // addPathSecondaryTarget/removePathSecondaryTarget bên LocationPositionStage3D.tsx.
  const [pathList, setPathList] = useState<{ id: string; name: string; targetUrl: string | null; secondaryTargetUrls: string[] }[]>([]);
  const [pathTargetUrl, setPathTargetUrl] = useState<string | null>(null);
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Transform" kiểu topview.ai — "làm thông số của
  // path") — Position/Rotation/Scale LIVE của path đang chọn, báo ngược qua onPathTransformChange, cùng
  // pattern selectedTransform/selectedCameraTransform ở trên.
  const [pathTransform, setPathTransform] = useState<PathTransformInfo | null>(null);
  // SỬA (phản hồi thật user: "xây dựng tính năng Motions") — tên clip đang phát CHO TỪNG nhân vật (key =
  // characterUrl, null = không phát gì/đứng yên bind pose) — chỉ để TÔ MÀU đúng nút đang active trên UI,
  // nguồn sự thật thật sự (mixer đang chạy clip nào) nằm trong LocationPositionStage3D qua
  // stageRef.current.setCharacterMotion(); state này chỉ đồng bộ theo, không điều khiển ngược.
  const [activeMotionByChar, setActiveMotionByChar] = useState<Record<string, string | null>>({});
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: "bấm giữ cạnh phải khối Medium Run rồi kéo qua-lại
  // để kéo dài/rút ngắn thời lượng" — xác nhận qua chat: thanh trượt kéo-dãn clip THÊM VÀO bên cạnh bảng
  // nổi Trim/Speed hiện có, thao tác trực tiếp trên timeline) — khoảng thời gian (giây, theo trục
  // timelineEndS) mà pill "Motion" của TỪNG nhân vật chiếm trên timeline — key = characterUrl. Khởi tạo
  // mặc định {start:0, end:min(8, timelineEndS)} ngay khi gán 1 động tác mới (xem handleApplyMotion-style
  // onClick trong motionsPanelBody), xoá khỏi map khi bấm "Dừng" (về bind pose). Chỉ ảnh hưởng ĐỘ RỘNG pill
  // hiển thị trên timeline hiện tại — CHƯA nối với engine phát thật theo đúng mốc giây scene (timeline
  // chưa có đồng hồ phát thật, "Current frame" vẫn tĩnh — xem ghi chú ở các SỬA khác cùng khu vực).
  const [motionRangeByChar, setMotionRangeByChar] = useState<Record<string, { start: number; end: number }>>({});
  // SỬA (phản hồi thật user: "path walk chưa điều chỉnh được") — y hệt motionRangeByChar ở trên nhưng dành
  // riêng cho pill "Path walk" (hàng Path) — tách state RIÊNG vì 1 nhân vật có thể vừa chạy Motion vừa đi
  // trên Path cùng lúc, mỗi pill cần khoảng [start,end] độc lập trên timeline, dùng chung map sẽ đè lên nhau.
  const [pathRangeByChar, setPathRangeByChar] = useState<Record<string, { start: number; end: number }>>({});
  // SỬA (phản hồi thật user: "kéo tay nhân vật tới 1 toạ độ, cánh tay tự uốn theo, lưu lại đặt tên, gọi
  // lại bằng tên") — poseEditActive: nhân vật ĐANG CHỌN có đang ở chế độ "chỉnh dáng tay" hay không (2 quả
  // cầu tay cầm IK đang hiện trong khung 3D); customPoseNames: danh sách TOÀN BỘ dáng đã lưu (không gắn
  // riêng nhân vật nào — xem onCustomPoseListChange); poseNameDraft: ô nhập tên lúc bấm "Lưu dáng".
  const [poseEditActive, setPoseEditActive] = useState(false);
  const [customPoseNames, setCustomPoseNames] = useState<string[]>([]);
  const [poseNameDraft, setPoseNameDraft] = useState("");
  // SỬA (phản hồi thật user: gửi ảnh khoanh đỏ vị trí trong khung 3D + "chuyển vị trí chức năng chỉnh
  // dáng toàn thân sang ô màu đỏ") — "Nắm tay"/"Khớp hông"/"Khớp cổ" đã chuyển hẳn thành 1 bảng NỔI ngay
  // trong khung 3D (xem LocationPositionStage3D.tsx, state floatingHandGripRef/floatingBodyJointRef cục
  // bộ trong đó) — bỏ hẳn state/handler tương ứng ở đây, không còn dùng.

  // Model nhân vật ADMIN thêm qua app/admin/character-models/page.tsx — đọc công khai, không cần đăng
  // nhập, nối thêm vào sau 4 preset Mixamo mặc định (xem CHARACTER_PRESETS). Không có thumbUrl (không
  // dựng ảnh preview tự động được lúc runtime, chỉ Blender offline mới làm được).
  const [customPresets, setCustomPresets] = useState<CharacterPreset[]>([]);
  useEffect(() => {
    fetch("/api/character-models")
      .then((res) => res.json())
      .then((data: { models?: { id: number; name: string; model_url: string }[] }) => {
        const models = data.models ?? [];
        setCustomPresets(
          models.map((m, i) => ({
            key: `custom-${m.id}`,
            label: m.name,
            color: CUSTOM_MODEL_COLORS[i % CUSTOM_MODEL_COLORS.length],
            modelUrl: m.model_url,
          }))
        );
      })
      .catch(() => {});
  }, []);
  const allCharacterPresets = [...CHARACTER_PRESETS, ...customPresets];

  // THÊM (phản hồi thật user: "xuất file .glb khi nào cần chỉnh sửa thì tải lên 3D app") — tải lên LẠI 1
  // file .glb đã xuất trước đó (nút ⬇ cạnh tên nhân vật, xem handleExportCharacterGlb) làm 1 nhân vật/đồ
  // vật MỚI trong cảnh, thêm thẳng từ máy qua blob: URL — KHÔNG qua server/database (khác hẳn trang quản
  // trị /admin/character-models, vốn lưu công khai dùng chung cho MỌI người dùng app). blob: URL chỉ tồn
  // tại trong phiên trình duyệt hiện tại, mất khi tải lại trang — chấp nhận được vì mục đích là "chỉnh sửa
  // nhanh trong 1 phiên làm việc", không phải lưu trữ lâu dài (muốn lưu lâu dài thì dùng /admin/character-models).
  const localModelFileInputRef = useRef<HTMLInputElement | null>(null);
  const importAsPropRef = useRef(false);
  const [importLocalModelError, setImportLocalModelError] = useState<string | null>(null);
  function handleImportLocalModelFile(file: File) {
    setImportLocalModelError(null);
    if (!file.name.toLowerCase().endsWith(".glb")) {
      setImportLocalModelError("Chỉ nhận file .glb");
      return;
    }
    const isProp = importAsPropRef.current;
    const blobUrl = URL.createObjectURL(file);
    const preset: CharacterPreset = {
      key: `local-${Date.now()}`,
      label: file.name.replace(/\.glb$/i, ""),
      color: CUSTOM_MODEL_COLORS[Math.floor(Math.random() * CUSTOM_MODEL_COLORS.length)],
      modelUrl: blobUrl,
      ...(isProp ? { rawScale: true, scale: 1 } : {}),
    };
    addCharacter(preset);
  }

  // SỬA (phản hồi thật user: "tiếp tục làm tiếp thư viện dáng") — danh sách dáng ADMIN đã lưu sẵn vào
  // database (xem lib/custom-poses.ts/app/api/poses), đọc qua route CÔNG KHAI /api/poses — y hệt cách
  // customPresets ở trên đọc model nhân vật admin thêm sẵn. Đây là "thư viện" DÙNG CHUNG cho mọi user,
  // khác hẳn danh sách "Lưu dáng" cá nhân/phiên làm việc (customPoseNames, nằm ở tab Motions).
  const [libraryPoses, setLibraryPoses] = useState<
    { id: number; name: string; pose_data: Record<string, [number, number, number, number]>; model_url: string | null }[]
  >([]);
  useEffect(() => {
    fetch("/api/poses")
      .then((res) => res.json())
      .then((data: { poses?: typeof libraryPoses }) => setLibraryPoses(data.poses ?? []))
      .catch(() => {});
  }, []);
  // SỬA (phản hồi thật user: "khi mình nhấn vào nút thư viện dáng sẽ hiện ra 2 đường dẫn — 1 là vào nơi
  // chứa trong máy, 2 là trong database") — tab "Thư viện dáng" giờ có 2 NGUỒN con chọn được: "database"
  // (danh sách admin lưu sẵn, đã có — libraryPoses) và "local" (đọc trực tiếp 1 file .json khách tự chọn
  // trên máy, chính là file đã tải xuống qua nút "Lưu dáng" trong khung 3D) — không cần qua server, đọc
  // file ngay phía trình duyệt rồi áp thẳng lên nhân vật.
  const [poseSourceTab, setPoseSourceTab] = useState<"local" | "database" | "photo">("database");
  const [localPoseError, setLocalPoseError] = useState<string | null>(null);
  const localPoseFileInputRef = useRef<HTMLInputElement | null>(null);
  // THÊM (tính năng "tạo dáng từ ảnh" — nguồn con thứ 3 của "Thư viện dáng") — user upload 1 ảnh người
  // đang tạo dáng, gọi /api/story-video/ai-pose-estimate (vision LLM ước lượng góc khớp), áp lên nhân
  // vật đang chọn (hoặc tự thêm 1 nhân vật mới nếu chưa chọn ai — xem spawnCharacterAndApplyPose, cùng
  // tinh thần với 2 nguồn con kia).
  const [poseFromPhotoLoading, setPoseFromPhotoLoading] = useState(false);
  const [poseFromPhotoError, setPoseFromPhotoError] = useState<string | null>(null);
  // THÊM (phản hồi thật user: "anh có thể đảo các model với nhau để thử" — route ai-pose-estimate đã
  // nhận sẵn tham số model + ALLOWED_MODELS whitelist từ trước, nhưng chưa có chỗ nào trên UI cho đổi —
  // luôn gọi mặc định (GPT-5.1) — thêm dropdown để tự chọn model đối chiếu kết quả, không cần sửa code
  // mỗi lần muốn thử model khác. Danh sách PHẢI khớp ALLOWED_MODELS ở route — không tự thêm model lạ ở
  // đây, route sẽ fallback về mặc định nếu gửi model không nằm trong whitelist.
  const POSE_PHOTO_MODELS: { value: string; label: string }[] = [
    { value: "openai/gpt-5.1", label: "GPT-5.1 (mặc định)" },
    { value: "anthropic/claude-sonnet-4.6", label: "Claude Sonnet 4.6" },
    { value: "google/gemini-3-flash-preview", label: "Gemini 3 Flash" },
  ];
  const [poseFromPhotoModel, setPoseFromPhotoModel] = useState(POSE_PHOTO_MODELS[0].value);
  const posePhotoFileInputRef = useRef<HTMLInputElement | null>(null);
  // THÊM (phản hồi thật user: "có phương pháp nào so sánh sự khác nhau của 3D và ảnh 2D không") — chụp
  // màn hình nhân vật 3D đang xem (renderCameraSnapshot với EXPORT_CURRENT_VIEW_ID = đúng góc camera user
  // đang orbit), gửi kèm referencePhotoUrl đã lưu lúc tạo dáng cho route so sánh (vision LLM) — cần user
  // tự xoay camera 3D về góc nhìn rõ nhất trước khi bấm, vì không biết trước góc nào là "đẹp nhất".
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareResult, setCompareResult] = useState<string | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);
  // THÊM (phản hồi thật user: "bây giờ đã có nhận biết sự khác biệt, có cách nào sửa thêm 3D theo chỉ
  // dẫn đó không" — đóng vòng lặp "phát hiện → sửa" bằng 1 cú click, không bắt user tự tay chỉnh từng
  // khớp theo mô tả bằng lời) — lưu lại dáng đã sửa (+ bodyYaw) mà compare-pose trả về kèm đoạn so
  // sánh, để nút "Áp dụng sửa đổi" riêng dùng applyEstimatedPose y hệt luồng "tạo dáng từ ảnh" ban đầu.
  const [compareCorrectedPose, setCompareCorrectedPose] = useState<EstimatedPose | null>(null);
  const [compareCorrectedBodyYaw, setCompareCorrectedBodyYaw] = useState(0);
  const [compareApplyError, setCompareApplyError] = useState<string | null>(null);
  // THÊM (phản hồi thật user: "GPT-5.1 anh thấy nhiều lần sai so với các model khác" — trước đây cố
  // định 1 model, giờ cho chọn giống hệt dropdown POSE_PHOTO_MODELS bên "Từ ảnh" — dùng lại CHÍNH mảng
  // đó, không tạo danh sách riêng, vì route compare-pose giờ nhận ĐÚNG whitelist ALLOWED_MODELS giống
  // ai-pose-estimate/route.ts).
  const [compareModel, setCompareModel] = useState(POSE_PHOTO_MODELS[0].value);
  async function handleComparePose() {
    if (!selectedChar?.referencePhotoUrl) return;
    setCompareLoading(true);
    setCompareError(null);
    setCompareResult(null);
    setCompareCorrectedPose(null);
    setCompareApplyError(null);
    try {
      const renderedImageUrl = stageRef.current?.renderCameraSnapshot(EXPORT_CURRENT_VIEW_ID, 1024, 1024);
      if (!renderedImageUrl) throw new Error("Không chụp được ảnh khung 3D hiện tại");
      const res = await fetch("/api/story-video/compare-pose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ originalImageUrl: selectedChar.referencePhotoUrl, renderedImageUrl, model: compareModel }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Không so sánh được");
      setCompareResult(data.comparison);
      if (data.correctedPose) {
        setCompareCorrectedPose(data.correctedPose as EstimatedPose);
        setCompareCorrectedBodyYaw(typeof data.bodyYaw === "number" ? data.bodyYaw : 0);
      }
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setCompareLoading(false);
    }
  }
  function handleApplyCorrectedPose() {
    if (!selectedChar || !compareCorrectedPose) return;
    setCompareApplyError(null);
    try {
      stageRef.current?.applyEstimatedPose(selectedChar.url, compareCorrectedPose);
      handleCharacterRotate(selectedChar.url, (compareCorrectedBodyYaw * Math.PI) / 180);
      stageRef.current?.focusViewCounteringTwist(compareCorrectedPose.spine.twist, compareCorrectedBodyYaw);
    } catch (err) {
      setCompareApplyError(err instanceof Error ? err.message : "Không áp dụng được");
    }
  }
  // THÊM (phản hồi thật user: "có cách nào nhận biết ảnh tham khảo là nam hay nữ để chọn đúng nhân vật
  // 3D" — cả 3 luồng "tạo dáng từ ảnh" trước giờ LUÔN spawn mặc định preset đầu tiên (allCharacterPresets[0]
  // = "Nam") khi chưa chọn sẵn nhân vật nào, không hề nhìn ảnh) — route RIÊNG (/api/story-video/
  // detect-gender, model nhẹ cố định) chỉ phân loại 1 từ nam/nữ, dùng CHUNG cho cả 3 luồng (kể cả luồng
  // MediaPipe thuần client-side — MediaPipe chỉ cho toạ độ khớp, không phân loại được giới tính, nên vẫn
  // cần gọi route này riêng). Lỗi phân loại (mạng/parse) không chặn tính năng chính — fallback về preset
  // "Nam" (hành vi cũ) nếu gọi lỗi, giống cách route tự fallback "nam" khi AI lỗi.
  const [genderBagDetectionWarning, setGenderBagDetectionWarning] = useState<string | null>(null);
  async function spawnCharacterMatchingGender(imageUrl: string): Promise<string> {
    // SỬA (bug thật đo được 2026-12-24, qua script test độc lập: gọi 2 request Y HỆT cùng lúc → 6/6 LẦN
    // ĐỀU THẤT BẠI 403 "not available in your region"; gọi TUẦN TỰ từng cái 1 → 6/6 LẦN ĐỀU THÀNH CÔNG) —
    // tài khoản OpenRouter này có giới hạn SỐ REQUEST ẢNH ĐỒNG THỜI cho model này (không phải ngẫu nhiên
    // như tưởng ban đầu) — 2 request chạy Promise.allSettled (song song) với CÙNG model luôn đụng giới hạn
    // đó, nên "tất cả hình 3d đều ra Nam, không đeo túi" dù ảnh gốc là nữ/có túi — không phải lỗi đoán sai,
    // mà 2 lệnh gọi luôn thất bại trước khi kịp đoán. Đổi sang gọi TUẦN TỰ (await từng cái, không
    // Promise.allSettled) — đổi lấy thêm ~1-2s độ trễ để đổi lấy tỉ lệ thành công gần như tuyệt đối, xứng
    // đáng hơn nhiều so với gọi song song mà luôn thất bại.
    // THÊM (phản hồi thật user: "hiện tại chưa thử túi thì đã phát hiện sai nam hay nữ rồi" — lỗi hạ tầng
    // OpenRouter định tuyến vùng khiến route fallback âm thầm, user tưởng nhầm là bug logic vì không cách
    // nào biết "ra Nam" là ĐÚNG hay do GỌI LỖI) — theo dõi riêng từng cờ usedFallback, gộp thành 1 cảnh báo
    // hiện rõ trên UI thay vì âm thầm sai (xem poseLibraryTargetPicker, setGenderBagDetectionWarning).
    let genderFailed = false;
    let bagFailed = false;
    let gender: "nam" | "nu" = "nam";
    try {
      const res = await fetch("/api/story-video/detect-gender", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl }),
      });
      const data = await res.json();
      if (data?.gender === "nu") gender = "nu";
      if (data?.usedFallback === true) genderFailed = true;
    } catch {
      genderFailed = true;
    }
    let hasBag = false;
    try {
      const res = await fetch("/api/story-video/detect-bag-accessory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl }),
      });
      const data = await res.json();
      if (data?.hasBag === true) hasBag = true;
      if (data?.usedFallback === true) bagFailed = true;
    } catch {
      bagFailed = true;
    }
    if (genderFailed && bagFailed) {
      setGenderBagDetectionWarning("Không nhận diện được giới tính và túi từ ảnh (lỗi tạm thời khi gọi AI) — đã dùng mặc định Nam/không túi, chọn lại thủ công nếu cần.");
    } else if (genderFailed) {
      setGenderBagDetectionWarning("Không nhận diện được giới tính từ ảnh (lỗi tạm thời khi gọi AI) — đã dùng mặc định Nam, chọn lại thủ công nếu cần.");
    } else if (bagFailed) {
      setGenderBagDetectionWarning("Không nhận diện được có túi hay không từ ảnh (lỗi tạm thời khi gọi AI) — mặc định không thêm túi, tự gắn thủ công nếu cần.");
    } else {
      setGenderBagDetectionWarning(null);
    }
    const preset = allCharacterPresets.find((p) => p.label === (gender === "nu" ? "Nữ" : "Nam")) ?? allCharacterPresets[0];
    const newUrl = addCharacter(preset);
    handleCharacterSelect(newUrl);
    // THÊM — ảnh có người đeo túi → tự thêm + gắn đúng prop "Túi đeo chéo" vào khớp Hông của nhân vật vừa
    // dựng, không cần user thao tác tay (Props → chọn nhân vật/khớp → Gắn thủ công). Dùng ĐÚNG offset mặc
    // định khi vừa gắn lần đầu — HẰNG SỐ CỐ ĐỊNH, KHÔNG đọc từ state propAttachOffsetPos/propAttachOffsetRotDeg
    // (state đó là giá trị thanh trượt đang hiển thị cho BẤT KỲ prop nào user đang chỉnh tay, có thể đã bị
    // kéo lệch khỏi mặc định — đọc từ đó sẽ vô tình làm mọi lần tự động gắn sau này lây giá trị chỉnh tay
    // không liên quan). Khớp "Hông" vì đây là khớp đã test kỹ nhất, ổn định nhất.
    if (hasBag) {
      const bagPreset = PROP_PRESETS.find((p) => p.key === "prop-bag-crossbody");
      if (bagPreset) {
        const bagUrl = addCharacter(bagPreset);
        stageRef.current?.attachPropToCharacterWhenReady(bagUrl, newUrl, "hips", [0.15, 0, 0.05], [0, 0, 0]);
      }
    }
    return newUrl;
  }
  // THÊM (phản hồi thật user: "có cách nào để mình không phải đánh dấu các khớp thủ công không" — xem
  // estimatePoseFromImageMediaPipe) — nút "tự động" chạy MediaPipe ngay trong trình duyệt, KHÔNG gọi
  // server/AI LLM/Fal.ai gì cả, miễn phí + tức thời.
  const [mediaPipePhotoLoading, setMediaPipePhotoLoading] = useState(false);
  const [mediaPipePhotoError, setMediaPipePhotoError] = useState<string | null>(null);
  // THÊM (phản hồi thật user: "ảnh có chân/tay che khuất sẽ bị đoán sai, có cách khắc phục không" — xem
  // computeLimbVisibility) — cảnh báo RIÊNG (không phải lỗi chặn kết quả) khi 1 chi có độ tin cậy thấp,
  // để user biết nên dùng "Click khớp tay" thủ công bù lại cho ĐÚNG chi đó thay vì tin nhầm kết quả.
  const [mediaPipeLowConfidenceWarning, setMediaPipeLowConfidenceWarning] = useState<string | null>(null);
  // SỬA (lỗi thật user phát hiện: đúng ảnh hoa, chân phải vẫn ra dáng đá bịa dù đã có cơ chế ép về 0 —
  // đo trực tiếp bằng MediaPipe trên ĐÚNG ảnh đó: legRight = min(hip 0.9999, knee 0.894, ankle 0.614) =
  // 0.614 — VƯỢT ngưỡng 0.5 cũ dù chân hoàn toàn không xuất hiện trong ảnh (ảnh cắt ngang eo). Nâng lên
  // 0.7 dựa trên số đo thật này (không phải đoán hằng số) — đủ cao để bắt đúng case 0.614 vừa đo được.
  const VISIBILITY_WARN_THRESHOLD = 0.7;
  const mediaPipePhotoFileInputRef = useRef<HTMLInputElement | null>(null);
  async function handleMediaPipePhotoFile(file: File) {
    setMediaPipePhotoError(null);
    setMediaPipeLowConfidenceWarning(null);
    setMediaPipePhotoLoading(true);
    try {
      const result = await estimatePoseFromImageMediaPipe(file);
      if (!result) throw new Error("Không nhận diện được người trong ảnh (thử ảnh rõ hơn, hoặc dùng cách click khớp thủ công bên dưới).");
      const { pose: rawAngles, bodyYaw, visibility } = result;
      const LIMB_LABELS: Record<keyof typeof visibility, string> = {
        armLeft: "tay trái",
        armRight: "tay phải",
        legLeft: "chân trái",
        legRight: "chân phải",
      };
      const lowConfidenceKeys = (Object.keys(visibility) as (keyof typeof visibility)[]).filter(
        (k) => visibility[k] < VISIBILITY_WARN_THRESHOLD
      );
      // SỬA (phản hồi thật user: "em chú ý đến chân nhưng lại bỏ tay — hình 2D hoàn toàn nhìn thấy tay
      // nhưng em dựng tay lại áp sát thân" — lỗi thật: ép CẢ TAY về tư thế trung tính chỉ vì điểm tin cậy
      // NGỮ NGHĨA (semantic visibility) của MediaPipe thấp, dù tay THỰC SỰ xuất hiện rõ trong ảnh (chỉ bị
      // tay áo phồng/chuyển động mờ làm giảm độ tự tin, KHÁC HẲN trường hợp chân — chân có bằng chứng HÌNH
      // HỌC chắc chắn không nằm trong khung hình, xem HIP_NEAR_BOTTOM_EDGE ở estimatePoseFromImageMediaPipe).
      // CHỈ ép về trung tính cho CHÂN (có bằng chứng hình học đáng tin), TAY luôn tin theo số MediaPipe tự
      // đoán (rawAngles), dù độ tin cậy thấp — giữ cảnh báo cho CẢ 4 chi để user biết, nhưng KHÔNG còn ép
      // số riêng cho tay nữa (đổi "lowConfidenceKeys" dùng cho ÁP SỐ → chỉ còn legLeft/legRight).
      const forceNeutralKeys = lowConfidenceKeys.filter((k) => k === "legLeft" || k === "legRight");
      const angles: EstimatedPose = {
        ...rawAngles,
        legLeft: forceNeutralKeys.includes("legLeft") ? { raise: 0, outward: 0, kneeBend: 0 } : rawAngles.legLeft,
        legRight: forceNeutralKeys.includes("legRight") ? { raise: 0, outward: 0, kneeBend: 0 } : rawAngles.legRight,
      };
      if (lowConfidenceKeys.length > 0) {
        const lowConfidenceLabels = lowConfidenceKeys.map((k) => LIMB_LABELS[k]);
        const forceNeutralLabels = forceNeutralKeys.map((k) => LIMB_LABELS[k]);
        const warnOnlyLabels = lowConfidenceLabels.filter((l) => !forceNeutralLabels.includes(l));
        const parts: string[] = [];
        if (forceNeutralLabels.length > 0) {
          parts.push(`${forceNeutralLabels.join(", ")} chắc chắn ngoài khung hình (hông đã ở mép ảnh) — đã đặt về tư thế đứng thẳng thay vì đoán mù.`);
        }
        if (warnOnlyLabels.length > 0) {
          parts.push(`${warnOnlyLabels.join(", ")} có độ tin cậy thấp (có thể do tay áo/chuyển động mờ) — vẫn áp số MediaPipe tự đoán, nhưng kiểm tra lại nếu thấy chưa đúng, dùng "Click khớp tay trên ảnh" để chỉnh chính xác hơn.`);
        }
        setMediaPipeLowConfidenceWarning(parts.join(" "));
      }
      // THÊM (nhận biết giới tính ảnh tham khảo) — luồng này không gọi AI gì cả (100% MediaPipe local),
      // nên khi cần spawn nhân vật mới PHẢI tự upload ảnh lên để route detect-gender có URL công khai gọi
      // vision model — chỉ upload khi THỰC SỰ cần spawn (đã chọn sẵn nhân vật thì khỏi tốn lượt upload/gọi).
      // SỬA (tính năng "so sánh 3D với ảnh gốc") — đọc dataUrl LUÔN (đọc file local, không tốn mạng), kể
      // cả khi đã chọn sẵn nhân vật (trước đây chỉ đọc khi cần spawn) — để lưu lại referencePhotoUrl bất
      // kể nhánh nào, nút "So sánh với ảnh gốc" cần ảnh này. data: URL dùng thẳng được cho OpenRouter
      // (xem callOpenRouter/cropZoomArm ở ai-pose-estimate/route.ts đã làm y hệt), không cần upload lên
      // Supabase storage chỉ để so sánh.
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      let charUrl: string;
      if (selectedChar) {
        charUrl = selectedChar.url;
      } else {
        const publicUrl = await uploadImageDirect(dataUrl, "/api/outfit-swap/upload", "outfit-swap-uploads");
        charUrl = await spawnCharacterMatchingGender(publicUrl);
      }
      stageRef.current?.applyEstimatedPoseWhenReady(charUrl, angles);
      // THÊM (phản hồi thật user: "ảnh quay nghiêng nhưng lúc nào dựng cũng chính diện") — xoay TOÀN THÂN
      // nhân vật khớp hướng camera trong ảnh gốc, không chỉ góc khớp — dùng ĐÚNG lever "Rotation Y" đã có
      // sẵn trong panel Transform (handleCharacterRotate), chỉ gọi bằng code thay vì gõ tay.
      handleCharacterRotate(charUrl, (bodyYaw * Math.PI) / 180);
      setCharacterReferencePhoto(charUrl, dataUrl);
      stageRef.current?.focusViewCounteringTwist(angles.spine.twist, bodyYaw);
    } catch (err) {
      setMediaPipePhotoError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setMediaPipePhotoLoading(false);
    }
  }
  // THÊM (nghiên cứu theo yêu cầu user: "SAM 3D Body (Meta)" — xem kế hoạch đã lưu, lỗi gốc rễ của cả
  // AI LLM lẫn MediaPipe là nhầm trái/phải khi quay lưng + bịa dáng khi bị che) — nguồn THỨ 3 (THỬ
  // NGHIỆM, song song, không thay 2 nguồn cũ), gọi route mới /api/story-video/sam3d-pose-estimate (model
  // human-mesh-recovery chuyên dụng của Meta qua fal.ai, trả toạ độ 3D THẬT thay vì số AI đoán bằng mắt).
  // Cần upload ảnh lấy URL công khai (khác MediaPipe chạy local) vì Fal.ai cần fetch được ảnh, không nhận
  // data: URI như OpenRouter.
  const sam3dPhotoFileInputRef = useRef<HTMLInputElement | null>(null);
  const [sam3dPhotoLoading, setSam3dPhotoLoading] = useState(false);
  const [sam3dPhotoError, setSam3dPhotoError] = useState<string | null>(null);
  // THÊM (tính năng "Video → 3D Animation", RGB MoCap/GEM-X — xem kế hoạch Phase 1, bán tự động) — khác
  // hẳn luồng pose-từ-ảnh ở trên (tạo 1 dáng TĨNH): đây là xử lý NGOÀI trình duyệt trên VM GPU riêng, mất
  // vài giờ (Claude tự xử lý tay, không có worker tự động), nên cần job queue + poll trạng thái thay vì
  // gọi API đồng bộ. status: "idle" (chưa gửi gì) | "uploading" (đang tải video lên) | "pending"/
  // "processing" (đã tạo job, đang chờ/đang xử lý) | "done" | "failed".
  const mocapVideoFileInputRef = useRef<HTMLInputElement | null>(null);
  const [mocapStatus, setMocapStatus] = useState<"idle" | "uploading" | "pending" | "processing" | "done" | "failed">("idle");
  const [mocapError, setMocapError] = useState<string | null>(null);
  const mocapPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    return () => {
      if (mocapPollRef.current) clearInterval(mocapPollRef.current);
    };
  }, []);
  // THÊM (Phase 3 — hỗ trợ video nhiều người, xem kế hoạch) — kiến trúc "crop-theo-người" đã verify thật:
  // GEM-X từ chối mọi cờ multi-person nhưng chạy bình thường nếu video CHỈ CÒN THẤY 1 người, nên khách tự
  // vẽ khung quanh từng người TRƯỚC khi gửi — VM sẽ crop theo đúng khung đó rồi chạy pipeline 1-người hiện
  // có ĐỘC LẬP cho từng khung. Toạ độ lưu dạng FRACTION (0..1), giống hệt armClickModal ở trên — quy đổi
  // ra pixel gốc video chỉ lúc xác nhận (handleBoxDrawConfirm), vì kích thước hiển thị <img> trên màn hình
  // khác kích thước thật của video.
  const MOCAP_MAX_PERSONS = 6;
  const [mocapMultiPersonMode, setMocapMultiPersonMode] = useState(false);
  const [mocapBoxDrawModal, setMocapBoxDrawModal] = useState<{
    file: File;
    frameUrl: string;
    nativeWidth: number;
    nativeHeight: number;
    boxes: { x: number; y: number; width: number; height: number }[];
    drawStart: { x: number; y: number } | null;
    drawCur: { x: number; y: number } | null;
  } | null>(null);
  type MocapPersonStatus = { personIndex: number; status: string; outputGlbUrl: string | null; errorMessage: string | null };
  const [mocapAssignModal, setMocapAssignModal] = useState<{ persons: MocapPersonStatus[] } | null>(null);
  const [mocapAssignSelections, setMocapAssignSelections] = useState<Record<number, string>>({});
  async function handleSam3dPhotoFile(file: File) {
    setSam3dPhotoError(null);
    setSam3dPhotoLoading(true);
    try {
      // SỬA (phản hồi thật user: "giảm dung lượng ảnh để gửi đi nhanh hơn" — đo thật thấy upload chiếm
      // 1.7-2.7s trong tổng ~10-13s của nút này) — nén/giảm kích thước ảnh TRƯỚC khi upload, dùng lại đúng
      // resizeImageFile đã có sẵn (maxDim 1800, ~1.5MB) — ảnh pose chỉ cần đủ rõ khớp xương, không cần giữ
      // nguyên ảnh gốc chụp điện thoại có thể vài chục MB.
      const resizedFile = await resizeImageFile(file);
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(resizedFile);
      });
      const publicUrl = await uploadImageDirect(dataUrl, "/api/outfit-swap/upload", "outfit-swap-uploads");
      const res = await fetch("/api/story-video/sam3d-pose-estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl: publicUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Không phân tích được dáng trong ảnh");
      const angles = data as EstimatedPose;
      const bodyYaw = typeof data.bodyYaw === "number" ? data.bodyYaw : 0;
      let charUrl: string;
      if (selectedChar) {
        charUrl = selectedChar.url;
        stageRef.current?.applyEstimatedPose(charUrl, angles);
      } else {
        charUrl = await spawnCharacterAndApplyEstimatedPose(publicUrl, angles);
      }
      handleCharacterRotate(charUrl, (bodyYaw * Math.PI) / 180);
      setCharacterReferencePhoto(charUrl, publicUrl);
      stageRef.current?.focusViewCounteringTwist(angles.spine.twist, bodyYaw);
    } catch (err) {
      setSam3dPhotoError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setSam3dPhotoLoading(false);
    }
  }
  // Poll /api/mocap/status mỗi 10 giây tới khi "done"/"failed" (pipeline tự động qua pg_cron, không có
  // webhook — xem kế hoạch Phase 2, mục "app/api/mocap/cron-tick").
  // SỬA (Phase 3 — nhiều người): `personCount > 1` → KHÔNG tự áp animation, hiện bảng cho khách tự gán
  // (đúng quyết định đã chốt) — video 1 người (personCount<=1) giữ nguyên hành vi tự áp thẳng như cũ.
  function pollMocapJob(jobId: number, characterUrl: string) {
    if (mocapPollRef.current) clearInterval(mocapPollRef.current);
    mocapPollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/mocap/status?jobId=${jobId}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Không hỏi được trạng thái job");
        if (data.status === "done") {
          if (mocapPollRef.current) clearInterval(mocapPollRef.current);
          const personCount: number = data.personCount ?? 1;
          if (personCount > 1) {
            setMocapAssignModal({ persons: data.persons ?? [] });
            setMocapAssignSelections({});
            // error_message ở đây (nếu có) là cảnh báo "X/Y người không xử lý được", KHÔNG phải job lỗi —
            // vẫn set mocapStatus="done" (đúng quyết định "báo xong kèm cảnh báo" đã chốt).
            setMocapError(data.errorMessage ?? null);
            setMocapStatus("done");
          } else if (data.outputGlbUrl) {
            await stageRef.current?.applyMocapAnimation(characterUrl, data.outputGlbUrl);
            setMocapStatus("done");
          }
        } else if (data.status === "failed") {
          if (mocapPollRef.current) clearInterval(mocapPollRef.current);
          setMocapError(data.errorMessage ?? "Xử lý thất bại");
          setMocapStatus("failed");
        } else {
          setMocapStatus(data.status);
        }
      } catch (err) {
        // Lỗi mạng tạm thời khi poll — KHÔNG dừng hẳn, thử lại ở lượt sau (khác hẳn lỗi submit ban đầu).
        console.error("Lỗi hỏi trạng thái mocap job:", err);
      }
    }, 10000);
  }
  // Upload video + tạo job — tách riêng khỏi handleMocapVideoFile để dùng chung cho CẢ luồng 1-người cũ
  // (boxes=[]) lẫn luồng nhiều người mới (boxes = khung khách vẽ, xem handleBoxDrawConfirm bên dưới).
  async function submitMocapJob(file: File, boxes: { x: number; y: number; width: number; height: number }[]) {
    setMocapError(null);
    if (!selectedChar) {
      setMocapError("Chọn 1 nhân vật trước — tính năng này chỉ áp chuyển động lên nhân vật đã có, không tự tạo nhân vật mới.");
      return;
    }
    setMocapStatus("uploading");
    try {
      const videoUrl = await uploadFileDirect(file, "/api/mocap/upload", "mocap-videos", {
        maxBytes: 100 * 1024 * 1024,
        allowedExt: ["mp4", "mov", "webm"],
      });
      const res = await fetch("/api/mocap/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoUrl, boxes }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Không tạo được job");
      setMocapStatus("pending");
      pollMocapJob(data.jobId, selectedChar.url);
    } catch (err) {
      setMocapError(err instanceof Error ? err.message : "Có lỗi xảy ra");
      setMocapStatus("failed");
    }
  }
  // Đọc 1 khung hình đại diện (giây giữa video) từ file local bằng <video>+<canvas> ẩn, KHÔNG qua server —
  // chỉ dùng để khách nhìn mà vẽ khung quanh từng người, không phải ảnh sẽ lưu/upload.
  function extractVideoFrame(file: File): Promise<{ dataUrl: string; width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.playsInline = true;
      const objectUrl = URL.createObjectURL(file);
      video.src = objectUrl;
      const cleanup = () => URL.revokeObjectURL(objectUrl);
      video.onloadedmetadata = () => {
        video.currentTime = Math.min(1, (video.duration || 0) / 2);
      };
      video.onseeked = () => {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          cleanup();
          reject(new Error("Không tạo được canvas đọc khung hình"));
          return;
        }
        ctx.drawImage(video, 0, 0);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        cleanup();
        resolve({ dataUrl, width: video.videoWidth, height: video.videoHeight });
      };
      video.onerror = () => {
        cleanup();
        reject(new Error("Không đọc được video để lấy khung hình"));
      };
    });
  }
  async function handleMocapVideoFile(file: File) {
    if (!mocapMultiPersonMode) {
      await submitMocapJob(file, []);
      return;
    }
    setMocapError(null);
    try {
      const frame = await extractVideoFrame(file);
      setMocapBoxDrawModal({
        file,
        frameUrl: frame.dataUrl,
        nativeWidth: frame.width,
        nativeHeight: frame.height,
        boxes: [],
        drawStart: null,
        drawCur: null,
      });
    } catch (err) {
      setMocapError(err instanceof Error ? err.message : "Không đọc được khung hình từ video");
    }
  }
  // Vẽ khung bằng kéo-thả (mousedown → mousemove → mouseup) trên ảnh khung hình đại diện — toạ độ lưu
  // dạng FRACTION (0..1) của <img> hiển thị, giống hệt cách handleArmClickImageClick đang làm ở trên, vì
  // fraction không đổi dù <img> hiển thị to/nhỏ khác kích thước thật của video.
  function handleBoxDrawMouseDown(e: React.MouseEvent<HTMLImageElement>) {
    if (!mocapBoxDrawModal) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    setMocapBoxDrawModal({ ...mocapBoxDrawModal, drawStart: { x, y }, drawCur: { x, y } });
  }
  function handleBoxDrawMouseMove(e: React.MouseEvent<HTMLImageElement>) {
    if (!mocapBoxDrawModal || !mocapBoxDrawModal.drawStart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setMocapBoxDrawModal({ ...mocapBoxDrawModal, drawCur: { x, y } });
  }
  function handleBoxDrawMouseUp() {
    if (!mocapBoxDrawModal || !mocapBoxDrawModal.drawStart || !mocapBoxDrawModal.drawCur) return;
    const { drawStart: s, drawCur: c } = mocapBoxDrawModal;
    const x = Math.min(s.x, c.x);
    const y = Math.min(s.y, c.y);
    const width = Math.abs(c.x - s.x);
    const height = Math.abs(c.y - s.y);
    const next = { ...mocapBoxDrawModal, drawStart: null, drawCur: null };
    // Bỏ qua khung quá nhỏ (click nhầm, không phải kéo thật) và chặn cứng ở MOCAP_MAX_PERSONS khung.
    if (width > 0.03 && height > 0.03 && next.boxes.length < MOCAP_MAX_PERSONS) {
      next.boxes = [...next.boxes, { x, y, width, height }];
    }
    setMocapBoxDrawModal(next);
  }
  function handleBoxDrawRemove(index: number) {
    if (!mocapBoxDrawModal) return;
    setMocapBoxDrawModal({ ...mocapBoxDrawModal, boxes: mocapBoxDrawModal.boxes.filter((_, i) => i !== index) });
  }
  function handleBoxDrawConfirm() {
    if (!mocapBoxDrawModal) return;
    const { file, nativeWidth, nativeHeight, boxes } = mocapBoxDrawModal;
    // Quy đổi fraction → pixel GỐC của video (ffmpeg crop cần toạ độ pixel thật) — chẵn hoá width/height vì
    // libx264 (yuv420p) yêu cầu kích thước chẵn, xem lib/mocap-vm-script.ts.
    const pixelBoxes = boxes.map((b) => ({
      x: Math.round(b.x * nativeWidth),
      y: Math.round(b.y * nativeHeight),
      width: Math.max(2, Math.round((b.width * nativeWidth) / 2) * 2),
      height: Math.max(2, Math.round((b.height * nativeHeight) / 2) * 2),
    }));
    setMocapBoxDrawModal(null);
    void submitMocapJob(file, pixelBoxes);
  }
  // Khách xác nhận bảng gán (mỗi người xử lý xong → 1 nhân vật trong cảnh hoặc "+ Tạo nhân vật mới") —
  // áp ĐÚNG animation GLB của người đó lên đúng nhân vật được chọn, dùng bản "chờ sẵn sàng" vì nhân vật
  // MỚI thêm (addCharacter) chưa chắc đã tải model .glb xong ngay khung hình kế tiếp.
  function handleMocapAssignConfirm() {
    if (!mocapAssignModal) return;
    for (const p of mocapAssignModal.persons) {
      if (p.status !== "done" || !p.outputGlbUrl) continue;
      const selection = mocapAssignSelections[p.personIndex];
      if (!selection) continue;
      const targetUrl = selection === "__NEW__" ? addCharacter(allCharacterPresets[0]) : selection;
      stageRef.current?.applyMocapAnimationWhenReady(targetUrl, p.outputGlbUrl);
    }
    setMocapAssignModal(null);
    setMocapAssignSelections({});
  }
  // THÊM (phản hồi thật user: "thử cách A trước" — sau khi phân tích vì sao chân AI đoán đúng cao còn tay
  // luôn sai (occlusion/foreshortening/biến thiên tư thế nhiều hơn hẳn) — CÁCH KHÁC cho riêng TAY: thay vì
  // AI đoán góc 3D bằng mắt, NGƯỜI THẬT click 6 điểm khớp (vai/khuỷu/cổ tay x2 bên) trực tiếp lên ảnh —
  // click 2D rất đáng tin (mắt người click đúng pixel khớp), chỉ còn ĐỘ SÂU (điểm nào gần/xa camera hơn)
  // cần model ước lượng (route mới /api/story-video/ai-pose-from-clicks, dùng ĐỘ DÀI XƯƠNG THẬT của nhân
  // vật để hiệu chỉnh tỉ lệ độ sâu — tính toán, không đoán hằng số). Spine/neck/leg vẫn dùng AI ước lượng
  // như cũ (đã đủ chính xác, không cần đổi) — chỉ OVERRIDE riêng armLeft/armRight bằng kết quả click.
  type ArmPointKey = "leftShoulder" | "rightShoulder" | "leftElbow" | "leftWrist" | "rightElbow" | "rightWrist";
  const ARM_CLICK_STEPS: { key: ArmPointKey; label: string }[] = [
    { key: "leftShoulder", label: "Vai TRÁI của người trong ảnh (vai bên phải màn hình nếu họ quay mặt vào bạn)" },
    { key: "leftElbow", label: "Khuỷu tay TRÁI" },
    { key: "leftWrist", label: "Cổ tay TRÁI" },
    { key: "rightShoulder", label: "Vai PHẢI của người trong ảnh (vai bên trái màn hình nếu họ quay mặt vào bạn)" },
    { key: "rightElbow", label: "Khuỷu tay PHẢI" },
    { key: "rightWrist", label: "Cổ tay PHẢI" },
  ];
  const [armClickModal, setArmClickModal] = useState<{
    imageUrl: string;
    points: Partial<Record<ArmPointKey, { x: number; y: number }>>;
    step: number;
  } | null>(null);
  const [armClickLoading, setArmClickLoading] = useState(false);
  const [armClickError, setArmClickError] = useState<string | null>(null);
  const armClickFileInputRef = useRef<HTMLInputElement | null>(null);

  async function handleArmClickFile(file: File) {
    setArmClickError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const publicUrl = await uploadImageDirect(dataUrl, "/api/outfit-swap/upload", "outfit-swap-uploads");
      setArmClickModal({ imageUrl: publicUrl, points: {}, step: 0 });
    } catch (err) {
      setArmClickError(err instanceof Error ? err.message : "Có lỗi xảy ra khi tải ảnh lên");
    }
  }

  function handleArmClickImageClick(e: React.MouseEvent<HTMLImageElement>) {
    if (!armClickModal || armClickModal.step >= ARM_CLICK_STEPS.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const stepKey = ARM_CLICK_STEPS[armClickModal.step].key;
    setArmClickModal({
      ...armClickModal,
      points: { ...armClickModal.points, [stepKey]: { x, y } },
      step: armClickModal.step + 1,
    });
  }

  function handleArmClickUndo() {
    if (!armClickModal || armClickModal.step === 0) return;
    const prevKey = ARM_CLICK_STEPS[armClickModal.step - 1].key;
    const newPoints = { ...armClickModal.points };
    delete newPoints[prevKey];
    setArmClickModal({ ...armClickModal, points: newPoints, step: armClickModal.step - 1 });
  }

  // Đợi model .glb nhân vật tải xong rồi mới đọc được độ dài xương thật — cùng kiểu polling đã dùng cho
  // applyEstimatedPoseWhenReady (nhân vật vừa thêm, characterIKRef chưa chắc có entry kịp lúc gọi).
  function getArmBoneLengthsWhenReady(characterUrl: string): Promise<{
    left: { upper: number; lower: number };
    right: { upper: number; lower: number };
  } | null> {
    return new Promise((resolve) => {
      const deadline = performance.now() + 5000;
      const tryGet = () => {
        const result = stageRef.current?.getArmBoneLengths(characterUrl) ?? null;
        if (result) return resolve(result);
        if (performance.now() > deadline) return resolve(null);
        setTimeout(tryGet, 100);
      };
      tryGet();
    });
  }

  async function handleArmClickSubmit() {
    if (!armClickModal) return;
    const points = armClickModal.points as Record<ArmPointKey, { x: number; y: number }>;
    if (ARM_CLICK_STEPS.some((s) => !points[s.key])) return;

    setArmClickLoading(true);
    setArmClickError(null);
    try {
      const charUrl = selectedChar ? selectedChar.url : await spawnCharacterMatchingGender(armClickModal.imageUrl);

      const boneLengths = await getArmBoneLengthsWhenReady(charUrl);
      if (!boneLengths) throw new Error("Không đọc được độ dài xương tay của nhân vật — thử lại");

      const [aiRes, clickRes] = await Promise.all([
        fetch("/api/story-video/ai-pose-estimate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageUrl: armClickModal.imageUrl, model: poseFromPhotoModel }),
        }),
        fetch("/api/story-video/ai-pose-from-clicks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageUrl: armClickModal.imageUrl, points, boneLengths }),
        }),
      ]);
      const aiData = await aiRes.json();
      if (!aiRes.ok) throw new Error(aiData.error ?? "Không phân tích được dáng trong ảnh (spine/neck/leg)");
      const clickData = await clickRes.json();
      if (!clickRes.ok) throw new Error(clickData.error ?? "Không tính được toạ độ tay từ điểm click");

      const finalPose: EstimatedPose = { ...(aiData as EstimatedPose), armLeft: clickData.armLeft, armRight: clickData.armRight };
      stageRef.current?.applyEstimatedPose(charUrl, finalPose);
      // THÊM (phản hồi thật user: "ảnh quay nghiêng nhưng lúc nào dựng cũng chính diện") — luồng này vẫn
      // gọi ai-pose-estimate cho spine/neck/leg, nên bodyYaw cũng lấy từ ĐÚNG kết quả đó.
      const bodyYaw = typeof aiData.bodyYaw === "number" ? aiData.bodyYaw : 0;
      handleCharacterRotate(charUrl, (bodyYaw * Math.PI) / 180);
      setCharacterReferencePhoto(charUrl, armClickModal.imageUrl);
      stageRef.current?.focusViewCounteringTwist(finalPose.spine.twist, bodyYaw);
      setArmClickModal(null);
    } catch (err) {
      setArmClickError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setArmClickLoading(false);
    }
  }
  // THÊM (phản hồi thật user: "chưa cần cho nhân vật di chuyển, cần tái hiện lại 8 hình tĩnh cho anh coi"
  // — xem lại TỪNG khung hình tĩnh đã trích, KHÔNG nội suy/chuyển động, để so sánh trực tiếp với từng
  // khung của video gốc) — lưu lại chuỗi vừa trích + nhân vật đang áp, cho 1 bộ nút "◀ Khung N/8 ▶" bấm
  // qua từng khung TĨNH riêng lẻ (gọi applyEstimatedPose với ĐÚNG keyframes[i].angles, không qua
  // getPoseAtTime nội suy gì cả).
  const [videoPoseDebug, setVideoPoseDebug] = useState<{ characterUrl: string; keyframes: PoseKeyframe[]; index: number; start: number } | null>(null);

  const [lightSettings, setLightSettings] = useState<LightSettings[] | null>(null);
  const [lightModalOpen, setLightModalOpen] = useState(false);
  // SỬA (phản hồi thật user: "khi chỉnh đèn hiệu ứng bóng phải thể hiện ngay trên 3D để người chỉnh còn
  // biết được, sau đó nhấn nút áp dụng" — đèn/bóng thật trong khung 3D chính (prop lightSettings truyền
  // xuống LocationPositionStage3D) TRƯỚC ĐÂY chỉ đổi lúc bấm "Áp dụng". State RIÊNG này giữ giá trị ĐANG
  // CHỈNH DỞ (cập nhật liên tục qua onPreview của LightSphereModal, xem JSX bên dưới) — null nghĩa là
  // không đang chỉnh gì (đóng panel, hoặc vừa Áp dụng/Đóng xong), lúc đó khung 3D dùng lại `lightSettings`
  // CHÍNH THỨC như cũ. Tách riêng khỏi `lightSettings` để nút "Đóng, không áp dụng" có thể HUỶ BỎ thay
  // đổi đang xem thử (chỉ cần set về null, khung 3D tự quay lại đúng giá trị đã lưu trước đó).
  const [previewLightSettings, setPreviewLightSettings] = useState<LightSettings[] | null>(null);

  const [characterLabels, setCharacterLabels] = useState(true);
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel đồ vật: nút "Place on object") — ref điều khiển NGƯỢC từ
  // cha xuống con (xem LocationPositionStage3DHandle) — chỉ dùng cho lệnh "đặt lên vật khác", các lệnh
  // khác (đặt xuống sàn, xoá) đổi thẳng state `characters` ở đây là đủ, không cần qua ref.
  const stageRef = useRef<LocationPositionStage3DHandle>(null);
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview") — node mount renderer THỨ HAI render ảnh
  // xem trước đúng góc camera vừa chọn (xem LocationPositionStage3D.tsx, prop cameraPreviewMountEl). Dùng
  // useState + callback ref (KHÔNG phải useRef thường) — panel bên phải ẩn hẳn div này khỏi DOM khi đang
  // chọn 1 nhân vật (characterPanelBody thay thế rightPanelBody), useRef thường sẽ giữ nguyên .current cũ
  // trỏ tới node ĐÃ BỊ GỠ, effect bên LocationPositionStage3D không hay biết; callback ref báo đúng mỗi
  // lần gắn/gỡ (null khi gỡ), effect có dependency thật sự thay đổi để tự gắn lại.
  const [cameraPreviewEl, setCameraPreviewEl] = useState<HTMLDivElement | null>(null);
  // SỬA (phản hồi thật user: "khi chưa chọn camera... chưa hiển thị nhân vật, chỉ hiện khi khách chọn góc
  // camera và đã hiện thị trong ô làm việc") — chỉ hiện section "Camera preview" khi THẬT SỰ còn ≥1 vật
  // thể camera trong cảnh — đếm số lượng BÁO NGƯỢC từ LocationPositionStage3D (onCamerasChanged, cập nhật
  // cả lúc thêm LẪN lúc xoá bằng phím Delete), không tự suy luận "đã từng bấm 1 lần là coi như còn mãi" —
  // xoá hết camera thì panel cũng ẩn lại ngay, không còn hiện ảnh preview CŨ đứng yên vô nghĩa.
  const [cameraActive, setCameraActive] = useState(false);
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel camera đầy đủ: dropdown chọn camera + đổi tên + Transform
  // nhập số + Lens + Control camera + Look-at) — toàn bộ state panel camera, cùng pattern với
  // selectedCharacterUrl/selectedTransform/renamingChar ở trên (characterPanelBody), chỉ là bản dành cho
  // camera — 2 panel ĐỘC LẬP nhau, không dùng chung state vì camera và nhân vật không bao giờ chọn đồng
  // thời (component 3D chỉ attach gizmo cho 1 vật tại 1 thời điểm).
  // SỬA (phản hồi thật user: "gộp nhân vật" giờ cho gộp CẢ camera) — thêm groupId (camera không có mảng
  // state đầy đủ như characters[] nên groupId sống trong userData của vật thể camera, báo ngược qua đây —
  // xem setCameraGroupId/reportCamerasList bên LocationPositionStage3D.tsx) để panel biết hiện đúng badge
  // "Đang gộp với" + trạng thái nút chip khi camera đang nằm trong 1 nhóm.
  const [cameraList, setCameraList] = useState<{ id: string; name: string; groupId?: string | null }[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const selectedCameraIdRef = useRef<string | null>(null);
  const [selectedCameraTransform, setSelectedCameraTransform] = useState<CameraTransformInfo | null>(null);
  const [renamingCamera, setRenamingCamera] = useState(false);
  const [cameraRenameDraft, setCameraRenameDraft] = useState("");
  const [cameraViewActive, setCameraViewActive] = useState(false);
  const [lookAtEnabled, setLookAtEnabled] = useState(false);
  const selectedCameraInfo = cameraList.find((c) => c.id === selectedCameraId) ?? null;
  // SỬA (lỗi thật phát hiện qua phản hồi user: "chọn nhân vật, chọn camera, rồi nhấp lung tung ra lưới 3D
  // mấy lần là bị [khung 3D đen]" — ĐÃ BỎ HẲN effect "tự chọn lại camera cuối cùng mỗi khi không còn gì
  // chọn" từng thêm trước đó. Effect đó ĐỐI ĐẦU trực tiếp với thao tác "bấm chỗ trống để bỏ chọn + xoay
  // view tự do" bên component 3D (handlePointerDown): bấm chỗ trống -> deselectCharacter() báo lên ->
  // effect NGAY LẬP TỨC gọi lại selectCameraById() GẮN LẠI gizmo vào camera trong CÙNG lúc orbit-drag vừa
  // khởi động (cùng 1 cú bấm) — bấm nhiều lần liên tục khiến việc gắn/gỡ gizmo và bắt đầu/kết thúc kéo
  // orbit chồng chéo race-condition lẫn nhau, rơi vào trạng thái camera hỏng (vị trí/góc suy biến, render
  // ra đen). Giữ lại ĐÚNG phần an toàn (auto-chọn LÚC VỪA TẠO camera mới, xem selectCharacter gọi trong
  // setCameraView bên component 3D) — đã đủ để panel hiện ngay khi đặt camera mà không đụng tới vòng đời
  // bấm-chọn/bấm-chỗ-trống bình thường nữa.
  // SỬA (phản hồi thật user, video mẫu topview.ai: dialog "Render preview" bấm từ nút Export — chọn
  // camera + Current frame/Frame range + Resolution + Aspect ratio rồi Download/"Send to canvas", thay vì
  // chụp thẳng canvas chính như trước — xem handleOpenExportModal, bỏ hẳn handleExport/canvasRef cũ vì
  // renderCameraSnapshot tự dựng renderer riêng, không cần canvas chính nữa) — toàn bộ state của dialog mới.
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportOutputType, setExportOutputType] = useState<"image" | "video">("image");
  const [exportCameraId, setExportCameraId] = useState("");
  const [exportFrame, setExportFrame] = useState(0);
  const [exportRangeStart, setExportRangeStart] = useState(0);
  const [exportRangeEnd, setExportRangeEnd] = useState(150);
  const [exportAspectKey, setExportAspectKey] = useState("16:9");
  const [exportResolutionKey, setExportResolutionKey] = useState("1080p");
  const [exportResultUrl, setExportResultUrl] = useState<string | null>(null);
  const [exportRendering, setExportRendering] = useState(false);
  // SỬA (phản hồi thật user: "có" — làm tiếp phần xuất Video) — kết quả video (object URL của Blob WebM,
  // KHÁC hẳn exportResultUrl là data URL ảnh PNG) + trạng thái tiến trình ghi (hiện "Đang render khung
  // x/y..." vì ghi video chậm hơn hẳn chụp ảnh, không auto-render lại mỗi lần đổi slider như Image).
  const [exportVideoUrl, setExportVideoUrl] = useState<string | null>(null);
  const [exportVideoProgress, setExportVideoProgress] = useState<string | null>(null);
  // SỬA (phản hồi thật user: render video 900 khung xong không ra video, không rõ lý do — bắt được là do
  // quá trình ghi 900 khung (≈30s thật) bị gián đoạn giữa chừng (vd dev server rebuild) và code cũ im lặng
  // quay về trạng thái rỗng, không báo gì) — lưu lỗi cụ thể để hiện cho user thay vì im lặng.
  const [exportVideoError, setExportVideoError] = useState<string | null>(null);
  // SỬA (phản hồi thật user: "chưa có nút dừng render" — render 900 khung mất ~30s+ thật, cần dừng giữa
  // chừng được, không bắt đợi hết) — cờ bằng ref (không phải state) vì vòng lặp render đọc giá trị MỚI
  // NHẤT mỗi khung hình qua await setTimeout, state cũ từ closure sẽ không thấy lần bấm dừng sau đó.
  const exportCancelRequestedRef = useRef(false);
  // SỬA (phản hồi thật user: "khi đang render video chưa xuất hiện trong render preview chỉ thấy khi đã
  // render xong" — muốn thấy TRỰC TIẾP khung hình đang ghi, không chỉ dòng chữ tiến trình) — mount thẳng
  // canvas ghi hình (từ beginVideoCapture) vào div này trong lúc render, gỡ ra khi xong/lỗi.
  const videoPreviewContainerRef = useRef<HTMLDivElement | null>(null);
  const EXPORT_ASPECTS: { key: string; label: string; ratio: number }[] = [
    { key: "16:9", label: "16:9", ratio: 16 / 9 },
    { key: "9:16", label: "9:16", ratio: 9 / 16 },
    { key: "1:1", label: "1:1", ratio: 1 },
    { key: "21:9", label: "21:9", ratio: 21 / 9 },
    { key: "4:3", label: "4:3", ratio: 4 / 3 },
  ];
  const EXPORT_RESOLUTIONS: { key: string; label: string; height: number }[] = [
    { key: "720p", label: "720p", height: 720 },
    { key: "1080p", label: "1080p", height: 1080 },
    { key: "1440p", label: "1440p", height: 1440 },
  ];
  function getExportSize() {
    const aspect = EXPORT_ASPECTS.find((a) => a.key === exportAspectKey)?.ratio ?? 16 / 9;
    const height = EXPORT_RESOLUTIONS.find((r) => r.key === exportResolutionKey)?.height ?? 1080;
    const width = Math.round((height * aspect) / 2) * 2;
    return { width, height };
  }
  function handleOpenExportModal() {
    // SỬA (phản hồi thật user: "khi không có camera thì lấy màn hình chính để render... có camera thì
    // chọn camera nào thì tuỳ chọn") — mặc định dùng camera ĐẦU TIÊN đã đặt nếu có, CHƯA có thì tự fallback
    // về EXPORT_CURRENT_VIEW_ID (góc nhìn orbit đang xem trong khung 3D chính) — dropdown "Camera" trong
    // dialog luôn liệt kê "Current view" là lựa chọn đầu tiên (xem JSX), đổi được bất kỳ lúc nào kể cả khi
    // đã có camera đặt sẵn.
    setExportCameraId(cameraList[0]?.id ?? EXPORT_CURRENT_VIEW_ID);
    setExportFrame(Math.round(timelineCurrentS * 30));
    setExportRangeStart(0);
    setExportRangeEnd(Math.round(timelineEndS * 30));
    setExportResultUrl(null);
    setExportVideoError(null);
    setExportModalOpen(true);
  }
  // SỬA (cùng lý do trên) — ghim mọi nhân vật/path tại ĐÚNG "Current frame" đang chọn trong dialog (KHÔNG
  // đụng tới playhead ngoài timeline — seekSceneToTime chỉ gọi thẳng xuống stage, không đổi timelineCurrentS)
  // rồi chụp 1 ảnh THẬT từ camera đã chọn, ở ĐÚNG kích thước Resolution×Aspect ratio hiện tại.
  function handleRenderExportImage() {
    if (!exportCameraId) return;
    setExportRendering(true);
    try {
      seekSceneToTime(exportFrame / 30);
      const { width, height } = getExportSize();
      const dataUrl = stageRef.current?.renderCameraSnapshot(exportCameraId, width, height) ?? null;
      setExportResultUrl(dataUrl);
    } finally {
      setExportRendering(false);
    }
  }
  function handleDownloadExportImage() {
    if (!exportResultUrl) return;
    const a = document.createElement("a");
    a.href = exportResultUrl;
    a.download = "3d-builder-render.png";
    a.click();
  }
  // "Send to canvas" (topview.ai) — ảnh vừa render trở thành ảnh đính kèm cho thanh prompt dưới cùng
  // (scenePromptImageFile, cùng field "Đính kèm ảnh" đã có sẵn), để dùng ngay làm input cho AI dựng cảnh
  // tiếp theo — đúng tinh thần "gửi ảnh vào canvas để làm tiếp" của bản gốc.
  async function handleSendExportToCanvas() {
    if (!exportResultUrl) return;
    const blob = await (await fetch(exportResultUrl)).blob();
    setScenePromptImageFile(new File([blob], "3d-builder-render.png", { type: "image/png" }));
    setExportModalOpen(false);
  }
  // SỬA (phản hồi thật user: "có" — làm tiếp phần xuất Video) — ghi THẬT 1 video WebM: dựng renderer riêng
  // (beginVideoCapture), lấy MediaStream từ canvas.captureStream(fps), MediaRecorder ghi stream đó trong
  // lúc ta LẦN LƯỢT seekSceneToTime() + renderVideoCaptureFrame() từng khung hình trong [rangeStart,
  // rangeEnd] — mỗi khung hình nghỉ đúng 1000/fps ms để MediaRecorder bắt kịp nhịp (ghi real-time, không
  // phải ghép ảnh tĩnh thành video — cách này giữ ĐÚNG chuyển động mượt của Motion/Path tại mọi khung hình
  // trung gian, không chỉ các khung hình chẵn). "Send to canvas" KHÔNG áp dụng cho video (ô đính kèm prompt
  // chỉ nhận ảnh) — chỉ còn Download .webm.
  async function handleRenderExportVideo() {
    if (!exportCameraId) return;
    exportCancelRequestedRef.current = false;
    setExportRendering(true);
    setExportVideoUrl(null);
    setExportVideoError(null);
    let cancelled = false;
    try {
      const { width, height } = getExportSize();
      const fps = 30;
      const canvas = stageRef.current?.beginVideoCapture(exportCameraId, width, height);
      if (!canvas) {
        setExportVideoError("Không khởi tạo được khung hình để ghi video. Thử chọn lại camera rồi bấm Render video lần nữa.");
        return;
      }
      // SỬA (cùng lý do trên) — gắn THẲNG canvas đang ghi vào khung preview để thấy ngay lúc đang render,
      // không đợi xong mới thấy. Canvas này là renderer.domElement mới tạo trong beginVideoCapture, chưa
      // gắn ở đâu khác nên gắn thẳng vào đây an toàn, không đụng DOM nào khác.
      const previewContainer = videoPreviewContainerRef.current;
      if (previewContainer) {
        previewContainer.innerHTML = "";
        canvas.style.maxWidth = "100%";
        canvas.style.maxHeight = "100%";
        canvas.style.width = "auto";
        canvas.style.height = "auto";
        previewContainer.appendChild(canvas);
      }
      const stream = canvas.captureStream(fps);
      const mimeType =
        ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "video/webm";
      const recorder = new MediaRecorder(stream, { mimeType });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      recorder.start();
      const total = Math.max(1, exportRangeEnd - exportRangeStart);
      // SỬA (cùng lý do trên) — nếu stage bị gỡ/khung hình mất giữa chừng (vd HMR rebuild lúc dev, hoặc
      // user rời trang), dừng vòng lặp NGAY và báo lỗi rõ thay vì tiếp tục gọi vào ref đã chết rồi im lặng
      // ra video rỗng.
      for (let frame = exportRangeStart; frame <= exportRangeEnd; frame++) {
        // SỬA (phản hồi thật user: "chưa có nút dừng render") — bấm nút Dừng chỉ set cờ ref này, vòng
        // lặp tự thoát sớm ở đầu khung hình TIẾP THEO — không dừng ngay giữa khung đang ghi dở.
        if (exportCancelRequestedRef.current) {
          cancelled = true;
          break;
        }
        if (!stageRef.current) {
          throw new Error("Khung 3D đã bị gỡ khỏi trang giữa lúc đang render (có thể do trang vừa tải lại).");
        }
        seekSceneToTime(frame / fps);
        stageRef.current.renderVideoCaptureFrame(exportCameraId);
        setExportVideoProgress(`Đang render khung ${frame - exportRangeStart + 1}/${total + 1}...`);
        await new Promise((r) => setTimeout(r, 1000 / fps));
      }
      recorder.stop();
      await stopped;
      if (chunks.length === 0) {
        // Dừng giữa chừng mà chưa ghi được khung nào — quay về trống, không coi là lỗi.
        if (!cancelled) {
          throw new Error("Không ghi được dữ liệu video nào (0 khung hình). Thử lại với range ngắn hơn.");
        }
      } else {
        // Dừng giữa chừng NHƯNG đã ghi được vài khung hình — vẫn trả về đoạn video đã ghi tới lúc đó,
        // hữu ích hơn hẳn việc huỷ bỏ hoàn toàn.
        setExportVideoUrl(URL.createObjectURL(new Blob(chunks, { type: mimeType })));
      }
    } catch (err) {
      setExportVideoError(err instanceof Error ? err.message : "Render video thất bại, thử lại.");
    } finally {
      stageRef.current?.endVideoCapture();
      if (videoPreviewContainerRef.current) videoPreviewContainerRef.current.innerHTML = "";
      setExportVideoProgress(null);
      setExportRendering(false);
    }
  }
  function handleCancelExportVideo() {
    exportCancelRequestedRef.current = true;
  }
  function handleDownloadExportVideo() {
    if (!exportVideoUrl) return;
    const a = document.createElement("a");
    a.href = exportVideoUrl;
    a.download = "3d-builder-render.webm";
    a.click();
  }
  // SỬA (cùng lý do trên) — tự render lại preview mỗi khi đổi camera/Current frame/Resolution/Aspect ratio
  // lúc dialog đang mở VÀ đang ở chế độ Image (Video phải bấm nút "Render video" riêng — xem JSX — vì ghi
  // video tốn vài giây, không hợp để auto-chạy mỗi lần kéo slider như Image).
  useEffect(() => {
    if (!exportModalOpen || exportOutputType !== "image" || !exportCameraId) return;
    handleRenderExportImage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportModalOpen, exportOutputType, exportCameraId, exportFrame, exportAspectKey, exportResolutionKey]);

  // SỬA (phản hồi thật user: "mình cần có cái này để thu cho các hình character thu lại cho gọn" —
  // ảnh mẫu nút "<" thu gọn panel) — panel trái (danh sách nhân vật/preset) có thể thu lại chỉ còn dải
  // icon, nhường chỗ cho khung 3D, giống TopView Film Studio.
  const [leftPanelCollapsed, setLeftPanelCollapsed] = useState(false);
  // SỬA (phản hồi thật user: gửi video quay màn hình điện thoại cho thấy khung 3D BIẾN MẤT hoàn toàn trên
  // màn hình hẹp — test lại bằng đúng kích thước 480×1072 xác nhận: panel trái (w-20 dải icon + w-72 nội
  // dung ≈368px) CỘNG panel phải (w-80=320px) CỘNG LẠI lớn hơn cả chiều rộng màn hình 480px, khung 3D ở
  // giữa (flex-1 min-w-0) bị ép co về gần như 0 — không phải lỗi thuật toán bắt chuột của vòng tròn xoay
  // (đã kiểm chứng đúng nhiều lần trên desktop), mà là lỗi BỐ CỤC TRANG chưa responsive cho màn hình hẹp/
  // điện thoại. Thêm "ngăn kéo" (drawer) toàn màn hình cho di động: dưới md (768px), 2 panel 2 bên ẨN hẳn
  // (khung 3D chiếm trọn chiều rộng), thay bằng thanh tab ngang dưới cùng — bấm vào mở panel tương ứng
  // dạng lớp phủ toàn màn hình, có nút đóng. Từ md trở lên giữ NGUYÊN bố cục 3 cột cũ, không đổi gì.
  const [mobileDrawer, setMobileDrawer] = useState<"none" | "left" | "right">("none");

  // SỬA (phản hồi thật user: thêm thanh prompt AI dàn cảnh — xem handleScenePromptSubmit) — tách phần
  // "tải ảnh lên + dựng khối 3D (depth/mask/horizonY)" ra khỏi handleBackgroundFile thành 1 hàm dùng
  // chung, vì thanh prompt AI cũng cần CHÍNH XÁC quy trình này khi khách đính kèm ảnh mới. Luôn cập nhật
  // state background/depth/mask/horizonY (để khung 3D + panel bên phải phản ánh đúng), trả về publicUrl
  // cho nơi gọi dùng tiếp (vd gọi AI scene-plan). Ném lỗi ra ngoài — nơi gọi tự quyết định hiển thị ở
  // đâu (bgError hay scenePromptError) thay vì hàm này tự set cứng vào 1 chỗ.
  // SỬA (phản hồi thật user: "khi mình chọn ảnh bối cảnh em làm thêm nút 1 chọn vị trí 2 dựng 3d 3 đổi
  // ảnh và khi nào nhấn chọn nút dựng 3d thì sam mới xuất hiện trên lưới 3d" — trước đây CHỌN ẢNH xong là
  // TỰ ĐỘNG gọi luôn AI dựng khối 3D (depth + SAM ground mask), tốn phí ngay cả khi khách chỉ đang thử
  // ảnh, chưa chắc dùng) — tách hẳn 2 bước: chọn ảnh (uploadBackgroundImageOnly, chỉ tải ảnh lên, KHÔNG
  // gọi AI) và dựng khối 3D (buildBlockoutForBackground, CHỈ chạy khi bấm nút "Dựng 3D" riêng, xem
  // handleBuildBlockoutClick + 3 nút trong rightPanelBody). SỬA tiếp (phản hồi thật user: "nút Scene +
  // prompt chỉ cần AI hiểu prompt và dùng mô hình như ảnh 2D, không cần dựng SAM" — trước đây
  // handleScenePromptSubmit gọi 1 hàm gộp cả upload lẫn dựng khối, giờ bỏ hẳn, chỉ còn
  // uploadBackgroundImageOnly cho CẢ 2 luồng) — "Dựng 3D" giờ là nút DUY NHẤT gọi SAM-3/depth.
  // SỬA (phản hồi thật user: "tìm cách cho đính kèm nhanh hơn" — đo log server xác nhận upload chỉ
  // ~1-2s, không phải chậm bất thường, nhưng bước ĐỌC FILE qua FileReader.readAsDataURL rồi mã hoá
  // base64 (phình thêm ~33% dung lượng) chỉ để NGAY SAU ĐÓ uploadImageDirect lại atob() GIẢI MÃ về Blob
  // nhị phân y hệt — vòng vo encode-rồi-decode hoàn toàn thừa, tốn thêm thời gian CPU + mạng không cần
  // thiết) — đổi sang uploadFileDirect (đã có sẵn, dùng cho upload model .glb admin), nhận thẳng File nhị
  // phân, bỏ qua hẳn vòng base64 — nhanh hơn, nhất là với ảnh càng lớn thì càng rõ rệt.
  // SỬA tiếp (phản hồi thật user: "khi tải ảnh lên ảnh đó dung lượng cao sẽ lâu, em giảm dung lượng
  // xuống" — xem resizeImageFile ở lib/upload-direct.ts) — thu nhỏ/nén ảnh TRÊN TRÌNH DUYỆT trước khi
  // upload, giảm hẳn số byte phải truyền qua mạng cho ảnh to (ảnh đã nhỏ sẵn thì giữ nguyên).
  async function uploadBackgroundImageOnly(file: File): Promise<string> {
    const resized = await resizeImageFile(file);
    const publicUrl = await uploadFileDirect(resized, "/api/outfit-swap/upload", "outfit-swap-uploads", {
      maxBytes: 3 * 1024 * 1024,
      allowedExt: ["jpg", "jpeg", "png", "webp"],
    });
    setBackgroundUrl(publicUrl);
    // Ảnh MỚI (khác hẳn ảnh cũ) chưa chắc đã có khối 3D tương ứng — xoá sạch depth/mask cũ, chờ khách
    // bấm "Dựng 3D" lại cho đúng ảnh này (tránh hiện nhầm khối 3D của ảnh trước). Xoá luôn cache bật/tắt
    // (blockoutCacheRef) — cache đó thuộc về ẢNH CŨ, giữ lại sẽ khiến bấm "Dựng 3D" lần đầu cho ảnh MỚI
    // vô tình "bật lại" nhầm khối 3D của ảnh trước thay vì gọi AI dựng đúng ảnh này.
    setDepthImageUrl(null);
    setGroundMaskUrl(null);
    blockoutCacheRef.current = null;
    return publicUrl;
  }

  async function buildBlockoutForBackground(publicUrl: string): Promise<void> {
    // Thử lấy cache trước (GET, không tốn tiền AI) — chỉ gọi POST (có thể tốn tiền) nếu ảnh này
    // chưa từng "Dựng khối 3D" trước đó, y hệt cách VideoTuYTuongClient.tsx đang làm.
    const cacheRes = await fetch(`/api/story-video/location-blockout?imageUrl=${encodeURIComponent(publicUrl)}`);
    const cached = await cacheRes.json();
    if (cached?.depthImageUrl || cached?.groundMaskUrl) {
      setDepthImageUrl(cached.depthImageUrl ?? null);
      setGroundMaskUrl(cached.groundMaskUrl ?? null);
      setHorizonY(typeof cached.horizonY === "number" ? cached.horizonY : 0.5);
      return;
    }
    const res = await fetch("/api/story-video/location-blockout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageUrl: publicUrl }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Dựng khối 3D thất bại");
    setDepthImageUrl(data.depthImageUrl ?? null);
    setGroundMaskUrl(data.groundMaskUrl ?? null);
    setHorizonY(typeof data.horizonY === "number" ? data.horizonY : 0.5);
  }

  async function handleBackgroundFile(file: File) {
    if (!user) {
      setBgError("Vui lòng đăng nhập trước");
      return;
    }
    setBgError(null);
    // SỬA (phản hồi thật user, khoanh đỏ: "chỉ cần góc phải màn hình xuất hiện ảnh 2D thôi chứ không xuất
    // hiện chức năng và chữ 'đang dựng bối cảnh 3D' — chức năng này chỉ làm việc khi nhấn vào nút dựng
    // 3D" — KHÔNG bật buildingBlockout ở đây nữa (cờ đó giờ dành riêng cho handleBuildBlockoutClick, nút
    // "Dựng 3D" thật); bật nhầm ở đây khiến overlay "Đang dựng khối 3D..." hiện SAI ngay lúc chỉ mới tải
    // ảnh lên, trong khi chưa hề gọi AI dựng khối gì cả (uploadBackgroundImageOnly chỉ tải ảnh, không
    // build). Chỉ tải ảnh lên là xong, đủ nhanh để không cần overlay loading riêng.
    setBgUploading(true);
    try {
      await uploadBackgroundImageOnly(file);
    } catch (err) {
      setBgError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setBgUploading(false);
    }
  }

  // SỬA (phản hồi thật user, khoanh đỏ nút "Đã dựng 3D": "khi mình muốn bỏ chọn SAM hiển thị trong lưới
  // 3D ta nhấn vào nút đã dựng 3D" — trước đây nút này bị `disabled` sau khi dựng xong, chỉ để xác nhận
  // trạng thái, không bấm lại được. Giờ bấm lại khi ĐANG hiện (depthImageUrl/groundMaskUrl đã có) sẽ TẮT
  // hiển thị (ẩn SAM + depth khỏi lưới 3D, về lại sàn phẳng xám) — lưu lại kết quả vừa tắt vào
  // blockoutCacheRef để bấm lần nữa BẬT LẠI tức thì, không cần gọi lại network/AI gì cả.
  const blockoutCacheRef = useRef<{ depthImageUrl: string | null; groundMaskUrl: string | null; horizonY: number } | null>(null);
  async function handleBuildBlockoutClick() {
    if (!backgroundUrl) return;
    setBgError(null);
    if (depthImageUrl || groundMaskUrl) {
      // Đang HIỆN -> tắt, nhớ lại để bật lại tức thì lần bấm sau.
      blockoutCacheRef.current = { depthImageUrl, groundMaskUrl, horizonY };
      setDepthImageUrl(null);
      setGroundMaskUrl(null);
      return;
    }
    if (blockoutCacheRef.current) {
      // Đang ẨN (đã dựng từ trước, chỉ tắt hiển thị) -> bật lại tức thì từ cache, không gọi lại AI.
      setDepthImageUrl(blockoutCacheRef.current.depthImageUrl);
      setGroundMaskUrl(blockoutCacheRef.current.groundMaskUrl);
      setHorizonY(blockoutCacheRef.current.horizonY);
      return;
    }
    // Chưa từng dựng -> gọi AI thật lần đầu.
    setBuildingBlockout(true);
    try {
      await buildBlockoutForBackground(backgroundUrl);
    } catch (err) {
      setBgError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setBuildingBlockout(false);
    }
  }

  // SỬA (phản hồi thật user, gửi ảnh mũi tên đỏ chỉ vào nút ▶ + hàng Motion có pill "Nhảy": "làm chức
  // năng play cho nhân vật khi mình chọn Motions trong lưới 3d" — xác nhận qua AskUserQuestion) — tách
  // thành 1 hàm DÙNG CHUNG cho cả nút ▶/⏸ trong thanh công cụ timeline LẪN nút "Play animation" riêng ở
  // hàng chip (user: "tạo lại nút play animation bên cạnh timeline" — timeline icon trước đó đã lấy mất
  // chỗ của icon tam giác play cũ, giờ tách icon play ra làm nút RIÊNG, dùng chung đúng 1 state
  // timelinePlaying để 2 nút luôn đồng bộ, không rời rạc). Bấm Phát → với MỌI nhân vật đang có Motion
  // gán sẵn (activeMotionByChar) gọi lại setCharacterMotion để đảm bảo đang chạy trong lưới 3D. Bấm Dừng
  // → gọi setCharacterMotion(url, null) cho từng nhân vật đó, về lại dáng đứng mặc định. Không đụng tới
  // Prop (rawScale) vì Prop không có hàng Motion.
  // SỬA (phản hồi thật user, video mẫu topview.ai: bấm Play — playhead TỰ chạy theo thời gian thật, dáng
  // nhân vật bám đúng playhead, dừng hẳn khi playhead qua khỏi khoảng gán động tác, y hệt hành vi scrub tay
  // đã làm trước đó) — bỏ hẳn cách cũ "gọi setCharacterMotion cho MỌI nhân vật phát lặp vô hạn độc lập với
  // playhead" (2 cơ chế chạy song song sẽ giành quyền điều khiển action lẫn nhau, giật hình) — giờ Play chỉ
  // đơn giản là CHẠY playhead (timelineCurrentS) bằng requestAnimationFrame theo delta thời gian thật, quay
  // về 0 khi chạm End (loop) — dáng nhân vật hoàn toàn do effect đồng bộ sẵn có (xem khai báo
  // motionRangeByChar) tự lo dựa theo timelineCurrentS, không cần gọi gì thêm ở đây. Pause = huỷ rAF, giữ
  // nguyên playhead tại chỗ (y hệt pause video thật, không snap về dáng đứng mặc định).
  function handleToggleTimelinePlayback() {
    const next = !timelinePlaying;
    setTimelinePlaying(next);
    // SỬA (phản hồi thật user: "có" — nối Path walk với playhead) — bỏ hẳn setPathPlaybackActive(next) ở
    // đây: path giờ CŨNG do effect đồng bộ theo timelineCurrentS điều khiển (seekPathMotion), y hệt Motion
    // — gọi thêm setPathPlaybackActive sẽ tạo ra 2 cơ chế chạy song song giành quyền điều khiển
    // group.position mỗi khung hình (đã gặp đúng lỗi này với Motion trước đó, xem SỬA ngay trên).
    if (next) {
      // Bấm Phát khi playhead ĐANG đứng ở cuối (vừa chạy hết, dừng lại) — tự quay về đầu rồi phát lại,
      // thay vì đứng yên vô nghĩa (đã ở cuối thì "chạy tiếp" không còn gì để chạy tới nữa).
      setTimelineCurrentS((prev) => (prev >= timelineEndSRef.current ? 0 : prev));
      timelineLastTsRef.current = performance.now();
      timelinePlaybackIntervalRef.current = setInterval(() => {
        const ts = performance.now();
        const deltaS = (ts - (timelineLastTsRef.current ?? ts)) / 1000;
        timelineLastTsRef.current = ts;
        setTimelineCurrentS((prev) => {
          const nextS = prev + deltaS;
          // SỬA (phản hồi thật user: "khi chạy hết thời gian thì cho dừng lại, muốn chạy tiếp lại bấm
          // phát" — trước đây tự ĐỘNG quay về 0 chạy lặp lại vô hạn khi chạm End) — dừng hẳn (huỷ interval
          // + tắt timelinePlaying, y hệt bấm nút ⏸ tay) và giữ nguyên playhead ĐÚNG tại mốc cuối (không
          // nhảy về 0), để bấm Phát lần sau biết mà TỰ quay về đầu nếu khách muốn (hành vi "Dừng ở cuối"
          // giống trình phát video thật, không phải loop).
          if (nextS >= timelineEndSRef.current) {
            if (timelinePlaybackIntervalRef.current !== null) {
              clearInterval(timelinePlaybackIntervalRef.current);
              timelinePlaybackIntervalRef.current = null;
            }
            setTimelinePlaying(false);
            return timelineEndSRef.current;
          }
          return nextS;
        });
      }, 1000 / 30);
    } else if (timelinePlaybackIntervalRef.current !== null) {
      clearInterval(timelinePlaybackIntervalRef.current);
      timelinePlaybackIntervalRef.current = null;
    }
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: thanh prompt "Create a 3D scene from an uploaded
  // image" — xác nhận qua AskUserQuestion: AI phân tích ảnh + prompt để TỰ đặt nhân vật/camera theo
  // đúng prompt, xem app/api/story-video/ai-scene-plan/route.ts) — bấm gửi trên thanh dưới cùng:
  // 1) có ảnh mới đính kèm thì CHỈ tải ảnh lên (uploadBackgroundImageOnly) — không tự gọi SAM-3/depth
  //    (generateLocationBlockout) nữa; không có ảnh mới thì dùng lại backgroundUrl đang có sẵn (khách chỉ
  //    muốn gõ thêm prompt cho ảnh đã tải trước đó).
  // SỬA (phản hồi thật user: "khi nào bấm nút Dựng 3D thì mới dựng SAM 3, còn nút Scene + prompt chỉ cần
  // AI hiểu prompt và dùng mô hình như trong ảnh 2D" — tách bạch rõ 2 việc, trước đây luồng này GỘP cả
  // dựng khối 3D (tốn tiền SAM-3 + depth) vào chung thao tác gửi prompt, dù mục đích chỉ là đặt mô hình
  // theo vị trí tham khảo từ ảnh 2D, không cần dựng địa hình gì cả) — đổi hẳn sang uploadBackgroundImageOnly
  // (chỉ tải ảnh, không gọi AI dựng khối). Việc đặt nhân vật/props vẫn chính xác bình thường: không có
  // groundCalib thì y2DToDepthResolved tự rơi về công thức xấp xỉ theo horizonY mặc định (xem hàm đó),
  // đủ dùng cho mục đích "đặt đúng vị trí tương đối theo mô tả", không cần độ chính xác tuyệt đối của
  // bảng hiệu chuẩn thật — khách muốn độ chính xác cao hơn thì tự bấm riêng nút "Dựng 3D".
  // 2) gọi AI scene-plan với đúng ảnh đó + prompt text.
  // 3) với mỗi nhân vật AI trả về: tìm preset khớp tên loại, thêm vào cảnh ĐÚNG toạ độ AI chọn, rồi gán
  //    động tác (nếu có) — phải ĐỢI 1 nhịp (setTimeout) để LocationPositionStage3D kịp dựng xong
  //    mannequin + tải model (effect "Dựng lại mannequin" chạy sau khi characters state cập nhật, là
  //    bất đồng bộ, gọi setCharacterMotion ngay lập tức sẽ không tìm thấy mixer nào cả).
  // 4) có gợi ý camera thì áp dụng luôn qua handleApplyCamera.
  // THÊM (phản hồi thật user: "đưa video vào để AI tham khảo tạo đường đi camera giống trong video" —
  // xác nhận "có") — trích `count` khung hình CÁCH ĐỀU theo thời gian (bỏ hẳn giây đầu/cuối — thường là
  // khung đen/chuyển cảnh, không đại diện cho nội dung video) ngay trên trình duyệt bằng <video> ẩn +
  // canvas, không cần tải video lên server nào cả — chỉ dùng tạm cho đúng 1 lượt gọi AI này.
  // SỬA (phản hồi thật user: "video gốc là bao nhiêu thì làm bấy nhiêu, trừ khi prompt ghi rõ thời lượng"
  // — mặc định TRƯỚC ĐÂY tổng thời lượng rơi về các hằng số cố định (2.4s/bước...) không liên quan gì tới
  // độ dài THẬT của video tham khảo) — trả về thêm `durationSeconds` (độ dài thật của video), gửi kèm cho
  // AI biết để dùng làm tổng thời lượng MẶC ĐỊNH khi prompt không tự nói rõ số giây khác.
  async function extractVideoFrames(file: File, count = 6): Promise<{ frames: string[]; durationSeconds: number }> {
    const url = URL.createObjectURL(file);
    try {
      const video = document.createElement("video");
      video.src = url;
      video.muted = true;
      video.playsInline = true;
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error("Không đọc được video"));
      });
      const duration = video.duration;
      if (!isFinite(duration) || duration <= 0) throw new Error("Video không hợp lệ");
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Không khởi tạo được canvas");
      const frames: string[] = [];
      let prevFrameData: string | null = null;
      for (let i = 0; i < count; i++) {
        const t = ((i + 0.5) / count) * duration; // bỏ hẳn 2 đầu mút, lấy đều ở giữa từng đoạn
        await new Promise<void>((resolve) => {
          video.onseeked = () => resolve();
          video.currentTime = t;
        });
        // SỬA (phản hồi thật user: "với video thật có chuyển động [mà kết quả vẫn không có chuyển động
        // gì]" — lỗi quen thuộc của <video>: sự kiện "seeked" đôi khi bắn ra TRƯỚC KHI khung hình đã tua
        // tới thật sự được giải mã/vẽ xong — tua nhanh liên tục trong vòng lặp dễ chụp trúng khung hình CŨ
        // còn sót lại trên màn hình, không phải khung hình MỚI vừa tua tới, khiến nhiều khung trích ra
        // trùng/gần giống nhau dù đã set currentTime khác nhau đúng cách) — chờ thêm 2 nhịp
        // requestAnimationFrame SAU "seeked" (kỹ thuật chuẩn để đảm bảo khung hình đã thật sự vẽ lên
        // <video> trước khi đọc sang canvas) rồi mới chụp.
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const frameData = canvas.toDataURL("image/jpeg", 0.7);
        // Cảnh báo sớm (console, không chặn) nếu 2 khung liên tiếp ra HỆT NHAU byte-for-byte — dấu hiệu rõ
        // ràng của đúng lỗi "chụp trúng khung cũ" nói trên, giúp xác minh lại nếu còn tái diễn.
        if (frameData === prevFrameData) console.warn(`[extractVideoFrames] khung hình ${i} giống hệt khung trước — có thể video chưa tua kịp`);
        prevFrameData = frameData;
        frames.push(frameData);
      }
      return { frames, durationSeconds: duration };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  // THÊM (phản hồi thật user: "tách riêng việc sao chép dáng người từ video để thử nghiệm trước khi tích
  // hợp" — xác nhận "ok") — chuyển 1 khung hình trích từ video (data URL) thành File thật, để tái dùng
  // ĐÚNG handlePosePhotoFile đã có sẵn (vốn nhận File, tự đọc lại qua FileReader) mà không cần sửa gì bên
  // trong hàm đó cả.
  function dataUrlToFile(dataUrl: string, filename: string): File {
    const [header, base64] = dataUrl.split(",");
    const mimeMatch = header.match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], filename, { type: mime });
  }
  async function handleScenePromptSubmit() {
    if (!user) {
      setScenePromptError("Vui lòng đăng nhập trước");
      return;
    }
    // SỬA (phản hồi thật user, gửi ảnh: "không nhấn nút Tạo được" khi CHỈ đính kèm video, chưa có ảnh bối
    // cảnh nào — trước đây bắt buộc phải có ảnh mới cho bấm, dù mục đích chỉ là test tham khảo camera từ
    // video) — nới điều kiện: có video đính kèm cũng đủ để bấm, dùng tạm khung hình ĐẦU TIÊN trích từ video
    // làm ảnh bối cảnh (xem bên dưới), không bắt buộc phải có ảnh riêng nữa trong trường hợp này.
    if (!scenePromptImageFile && !backgroundUrl && !cameraRefVideoFile) {
      setScenePromptError("Cần tải lên 1 ảnh hoặc 1 video trước (hoặc đã có ảnh bối cảnh sẵn)");
      return;
    }
    setScenePromptError(null);
    setScenePromptLoading(true);
    try {
      // Có video tham khảo chuyển động camera đính kèm thì trích khung hình TRƯỚC khi gọi AI — lỗi đọc
      // video (file hỏng/định dạng lạ) không chặn hẳn cả lượt gửi, chỉ bỏ qua phần tham khảo video đó.
      const videoExtract = cameraRefVideoFile
        ? await extractVideoFrames(cameraRefVideoFile).catch(() => ({ frames: [] as string[], durationSeconds: 0 }))
        : { frames: [] as string[], durationSeconds: 0 };
      const videoFrames = videoExtract.frames;
      const imageUrl = scenePromptImageFile
        ? await uploadBackgroundImageOnly(scenePromptImageFile)
        : backgroundUrl
          ? (backgroundUrl as string)
          : videoFrames[0]; // không có ảnh riêng nào — tạm dùng khung hình đầu của chính video làm ảnh bối cảnh
      if (!imageUrl) throw new Error("Không đọc được ảnh/video — thử lại");
      // Khung đầu đã dùng làm ảnh bối cảnh (imageUrl) thì không gửi trùng lại trong danh sách tham khảo
      // chuyển động nữa — chỉ các khung CÒN LẠI mới thật sự là "tham khảo chuyển động" cho AI.
      const cameraRefFrames = imageUrl === videoFrames[0] ? videoFrames.slice(1) : videoFrames;

      const res = await fetch("/api/story-video/ai-scene-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageUrl,
          prompt: scenePromptText,
          model: scenePromptModel,
          cameraRefFrames,
          cameraRefVideoDurationSeconds: cameraRefVideoFile ? videoExtract.durationSeconds : undefined,
        }),
      });
      const plan = await res.json();
      if (!res.ok) throw new Error(plan.error ?? "AI không dựng được cảnh, thử lại");

      // SỬA (phản hồi thật user: "setTimeout(1200) cố định có thể gán động tác trước khi model .glb tải
      // xong, bị rớt âm thầm" — xem ghi chú đầy đủ ở setCharacterMotionWhenReady) — đổi sang bản "chờ sẵn
      // sàng" (polling, không giới hạn thời gian cứng) cho từng nhân vật, không còn phụ thuộc đoán mốc
      // thời gian cố định nữa.
      // THÊM (phản hồi thật user: "camera orbit quanh cô gái rồi chuyển sang người đàn ông" — AI tham
      // chiếu nhân vật theo INDEX trong mảng "characters" nó vừa trả về (xem comment VALID_CAMERA_MOVES ở
      // route), nên phải lưu lại url THẬT theo ĐÚNG thứ tự đặt ở đây để resolve index -> url thật bên
      // dưới, dùng cho cameraSequence.
      const placedCharacterUrls: string[] = [];
      for (const spec of plan.characters ?? []) {
        const preset = allCharacterPresets.find((p) => p.label === spec.type) ?? allCharacterPresets[0];
        const url = addCharacterAt(preset, spec.x, spec.y);
        placedCharacterUrls.push(url);
        const motion = spec.motion ?? null;
        if (motion) {
          stageRef.current?.setCharacterMotionWhenReady(url, motion);
          setActiveMotionByChar((prev) => ({ ...prev, [url]: motion }));
          setMotionRangeDefault(url);
        }
      }
      // THÊM (phản hồi thật user: "bàn ghế cũng có thể lấy trong props" — đồ vật AI đặt vào cảnh dùng
      // ĐÚNG cơ chế addCharacterAt y hệt nhân vật, vì props/nhân vật sống chung 1 mảng `characters` state
      // — xem PROP_PRESETS). Preset không khớp tên nào (lẽ ra không xảy ra vì route đã lọc theo VALID_PROPS)
      // thì bỏ qua, không đặt preset mặc định sai loại.
      for (const spec of plan.props ?? []) {
        const preset = PROP_PRESETS.find((p) => p.label === spec.type);
        if (preset) addCharacterAt(preset, spec.x, spec.y);
      }
      if (plan.camera) {
        const camPreset = CAMERA_PRESETS.find((c) => c.label === plan.camera);
        if (camPreset) handleApplyCamera(camPreset);
      }
      // THÊM (phản hồi thật user: "camera từ từ tiến vào quanh cô gái quay 1 vòng sau đó chuyển sang người
      // đàn ông" — chuỗi NHIỀU bước, có orbit quanh nhân vật + cắt cảnh, xem playCameraSequenceWhenReady)
      // — áp SAU "camera" tĩnh (nếu có) để chuỗi chạy từ đúng góc vừa đặt. Resolve targetCharacterIndex
      // (AI trả) -> url thật vừa đặt (placedCharacterUrls, đúng thứ tự) — index không hợp lệ (ngoài phạm
      // vi) thì bỏ targetUrl, playCameraSequence tự bỏ qua đúng bước đó (xem comment ở hàm đó).
      const cameraSequenceSteps: CameraStepClient[] = (plan.cameraSequence ?? []).map(
        (s: { type: string; targetCharacterIndex: number | null; durationSeconds: number | null; framing: "full" | "upper" }) => ({
          type: s.type,
          targetUrl: s.targetCharacterIndex !== null ? placedCharacterUrls[s.targetCharacterIndex] : undefined,
          durationSeconds: s.durationSeconds ?? undefined,
          framing: s.framing,
        })
      );
      if (cameraSequenceSteps.length > 0) {
        // SỬA (phản hồi thật user: "khi xem lại trong scene thì không có camera" — thử dùng cameraActive
        // (state báo ngược bất đồng bộ) để quyết định có tự tạo camera mặc định không, nhưng vẫn lệch —
        // chuyển hẳn việc "đảm bảo có camera" vào BÊN TRONG playCameraSequenceWhenReady, đọc trực tiếp
        // scene thật thay vì qua state trung gian, xem comment đầy đủ ở hàm đó) — không cần làm gì thêm ở
        // đây nữa.
        setLastCameraSequence(cameraSequenceSteps);
        stageRef.current?.playCameraSequenceWhenReady(cameraSequenceSteps).then((result) => registerCameraSequence(result, cameraSequenceSteps));
      }
      setScenePromptText("");
      setScenePromptImageFile(null);
      setCameraRefVideoFile(null);
    } catch (err) {
      setScenePromptError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setScenePromptLoading(false);
    }
  }

  // SỬA (phản hồi thật user: "AI phân tích ảnh để tự đặt nhân vật theo đúng prompt" — xem
  // handleScenePromptSubmit) — tách riêng phần "thêm nhân vật tại toạ độ x/y bất kỳ" ra khỏi addCharacter
  // (trước đây LUÔN cố định x=0.5,y=0.75) để dùng chung được cho cả 2 nơi: bấm chọn preset ở sidebar
  // (giữ nguyên hành vi cũ, đứng giữa thảm) VÀ AI đặt theo toạ độ tự tính từ ảnh. Trả về url vừa tạo để
  // nơi gọi (AI flow) tiện gắn thêm động tác ngay sau đó.
  function addCharacterAt(preset: CharacterPreset, x: number, y: number): string {
    const id = nextCharIdRef.current++;
    const url = `3d-builder-${preset.key}-${id}`;
    setCharacters((prev) => [
      ...prev,
      {
        // url chỉ dùng làm KHOÁ định danh nội bộ, phải DUY NHẤT cho mỗi nhân vật đã đặt, kể cả trùng
        // preset, nên gắn thêm số đếm tăng dần.
        url,
        name: `${preset.label}_${id}`,
        color: preset.color,
        modelUrl: preset.modelUrl,
        x,
        y,
        showLabel: characterLabels,
        // SỬA (phản hồi thật user: "thanh niên"/"trẻ em" giờ dùng CHUNG model X Bot với "Nam", chỉ khác
        // tỉ lệ ban đầu — xem CHARACTER_PRESETS.scale) — đặt sẵn scaleX/Y/Z = preset.scale lúc vừa thêm
        // vào cảnh (field Transform > Scale ở panel đọc/ghi đúng field này, khách chỉnh lại bình thường
        // sau đó); preset không khai báo scale (Nữ/Nam) thì giữ mặc định 1 (bỏ trống, không set gì).
        ...(preset.scale !== undefined ? { scaleX: preset.scale, scaleY: preset.scale, scaleZ: preset.scale } : {}),
        ...(preset.rawScale ? { rawScale: true } : {}),
      },
    ]);
    return url;
  }
  function addCharacter(preset: CharacterPreset): string {
    // SỬA (phản hồi thật user: "nhân vật 2 khi xuất hiện không chồng lên vị trí của nhân vật 1" — ĐẢO
    // NGƯỢC quyết định cũ "chồng đúng tâm, khách tự kéo ra nếu muốn tách") — nhân vật ĐẦU TIÊN vẫn đứng
    // đúng tâm thảm (x=0.5) như cũ, nhưng từ nhân vật THỨ 2 trở đi tự dàn sang 2 bên luân phiên (phải rồi
    // tới trái, xa dần tâm mỗi 2 người) để không bao giờ chồng khít lên nhân vật đứng trước — y giữ
    // nguyên 0.75 (cùng hàng, chỉ tách theo chiều ngang x).
    // SỬA (phản hồi thật user: "2 nhân vật đè lên nhau" khi tải dáng NHÓM — dùng addCharacterSpawnIndexRef
    // (ref đếm riêng, tăng đồng bộ) THAY VÌ characters.length (state, không cập nhật kịp giữa 2 lần gọi
    // addCharacter liên tiếp trong cùng 1 vòng lặp) để tính thứ tự — xem khai báo ref để biết đầy đủ lý do.
    const index = addCharacterSpawnIndexRef.current++; // 0 = nhân vật đầu tiên
    const step = 0.09; // ~0.45 world unit mỗi bước — đủ tách 2 nhân vật đứng cạnh nhau không chồng người
    const offsetX = index === 0 ? 0 : (index % 2 === 1 ? 1 : -1) * Math.ceil(index / 2) * step;
    return addCharacterAt(preset, Math.max(0.05, Math.min(0.95, 0.5 + offsetX)), 0.75);
  }

  function removeCharacter(url: string) {
    // SỬA (phản hồi thật user: gửi ảnh "khi xóa nhân vật mà bảng này vẫn còn" — bảng "CHỈNH DÁNG TOÀN
    // THÂN (IK)" bị bỏ quên, không tự tắt khi chính nhân vật đang chỉnh/đang chọn bị xoá khỏi cảnh — xoá
    // xong khung 3D trống trơn nhưng bảng nổi vẫn hiện, vì nó chỉ đóng qua đúng 1 đường (handleCharacterSelect,
    // xem comment ở đó) mà việc xoá nhân vật trước giờ không hề gọi tới. Tái dùng ĐÚNG handleCharacterSelect(null)
    // (đã tự lo thoát "chỉnh dáng tay"/xoá selectedTransform/renamingChar) khi nhân vật bị xoá CHÍNH LÀ nhân
    // vật đang chọn — không ảnh hưởng gì khi xoá 1 nhân vật KHÁC (không đang chọn/đang chỉnh).
    if (selectedCharacterUrlRef.current === url) handleCharacterSelect(null);
    setCharacters((prev) => prev.filter((c) => c.url !== url));
  }

  // THÊM (user hỏi "nhân bản nhân vật gọi là gì" rồi xác nhận "có" làm luôn) — Nhân bản 1 nhân vật/prop
  // đang có trong cảnh: copy TOÀN BỘ field của PositionedCharacter (màu/tint, model, rotation, elevation,
  // scale, showLabel, rawScale, groupId — bản sao tự vào CHUNG nhóm gộp với bản gốc nếu có) TRỪ url/name
  // (phải duy nhất, sinh mới) và x (lệch sang 1 bên như addCharacter() đã làm cho nhân vật thứ 2 trở đi,
  // để không đè khít lên bản gốc). Dáng/Motion đang áp dụng (activeMotionByChar/motionRangeByChar) cũng
  // copy theo, vì 2 map này đánh theo url, không nằm trong PositionedCharacter. KHÔNG copy việc đã gán vào
  // path (targetUrl/secondaryTargetUrls sống trong pathsRef bên LocationPositionStage3D.tsx, không phải
  // state cha) — tự ý kéo bản sao vào đi chung path gốc dễ gây bất ngờ hơn là hữu ích.
  // THÊM (phản hồi thật user: "xuất file .glb khi nào cần chỉnh sửa thì tải lên 3D app" — sau khi áp
  // chuyển động từ Video → 3D Animation, muốn TẢI VỀ MÁY được cả nhân vật lẫn chuyển động thành 1 file
  // .glb duy nhất, để sau này tải lên lại (xem handleImportLocalCharacterFile) và tiếp tục chỉnh sửa mà
  // không cần chạy lại pipeline video → tốn credit/thời gian lần nữa) — tái dùng exportCharacterGlb mới
  // thêm ở LocationPositionStage3D.tsx, chỉ còn việc tải file xuống ở đây.
  const [exportCharGlbError, setExportCharGlbError] = useState<string | null>(null);
  async function handleExportCharacterGlb(url: string) {
    setExportCharGlbError(null);
    try {
      const blob = await stageRef.current?.exportCharacterGlb(url);
      if (!blob) throw new Error("Không xuất được — thử lại sau khi model tải xong.");
      const char = characters.find((c) => c.url === url);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${char?.name ?? "nhan-vat"}.glb`;
      a.click();
    } catch (err) {
      setExportCharGlbError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    }
  }
  function duplicateCharacter(url: string) {
    const source = characters.find((c) => c.url === url);
    if (!source) return;
    const id = nextCharIdRef.current++;
    const label = source.name.replace(/_\d+$/, "");
    const newUrl = `3d-builder-dup-${id}`;
    const step = 0.09;
    const newX = Math.max(0.05, Math.min(0.95, source.x + step));
    // SỬA (lỗi thật user phát hiện: nhân bản 1 nhân vật đã tạo dáng bằng ảnh/SAM 3D Body ra T-pose mặc
    // định, không giữ đúng dáng) — chụp lại dáng BONE THẬT của nhân vật gốc TRƯỚC khi model mới (bind-pose)
    // kịp load, rồi áp lại bằng applyPoseDataWhenReady — xem ghi chú đầy đủ ở getPoseSnapshot
    // (LocationPositionStage3D.tsx). Dáng dạng "Motion" (animation clip) vẫn copy như cũ bên dưới, không
    // đụng gì — 2 cơ chế pose khác nhau, chạy song song không xung đột.
    const poseSnapshot = stageRef.current?.getPoseSnapshot(url);
    setCharacters((prev) => [...prev, { ...source, url: newUrl, name: `${label}_${id}`, x: newX }]);
    if (poseSnapshot) stageRef.current?.applyPoseDataWhenReady(newUrl, poseSnapshot);
    const motion = activeMotionByChar[url];
    if (motion) {
      setActiveMotionByChar((prev) => ({ ...prev, [newUrl]: motion }));
      const range = motionRangeByChar[url];
      if (range) setMotionRangeByChar((prev) => ({ ...prev, [newUrl]: range }));
    }
  }

  // SỬA (phản hồi thật user: "làm thêm nút gộp nhân vật... muốn gộp 2 nhân vật lại với nhau" — xác nhận
  // qua AskUserQuestion: gộp = di chuyển/xoay CÙNG NHAU như 1 khối) — bấm tên 1 nhân vật/camera KHÁC trong
  // danh sách để gộp/tách: vật đang chọn chưa có nhóm thì sinh groupId MỚI gán cho cả 2; đã có nhóm thì
  // người mới bấm gia nhập ĐÚNG groupId đó; bấm lại đúng người đã CÙNG nhóm thì tách riêng người đó ra
  // (nếu nhóm chỉ còn lại đúng 1 người thì xoá luôn groupId của người đó — "nhóm 1 người" vô nghĩa).
  // SỬA (phản hồi thật user: "nhóm gộp cho gộp cả camera" — trước đây hàm này chỉ thao tác trên
  // selectedChar/characters state, giờ tổng quát hoá nhận thẳng 2 id (nhân vật HAY camera, dùng CHUNG 1
  // namespace id — xem characterUrl/cameraList.id khắp file này) để gọi được từ CẢ panel nhân vật lẫn
  // panel camera. groupId của nhân vật vẫn sống trong characters[] state (setCharacters như cũ); groupId
  // của camera KHÔNG có mảng state đầy đủ ở đây nên phải set qua lệnh xuống stage (setCameraGroupId, xem
  // applyGroupIdTo) — gọi CẢ 2 đường luôn, bên nào không khớp id thì tự no-op (cùng cách camera id vẫn
  // được truyền qua onCharacterMove/onCharacterElevate ở LocationPositionStage3D.tsx mà không gây lỗi).
  function getGroupIdOf(id: string): string | undefined {
    return characters.find((c) => c.url === id)?.groupId ?? cameraList.find((c) => c.id === id)?.groupId ?? undefined;
  }
  function countGroupMembers(groupId: string): number {
    const charCount = characters.filter((c) => c.groupId === groupId).length;
    const camCount = cameraList.filter((c) => c.groupId === groupId).length;
    return charCount + camCount;
  }
  function applyGroupIdTo(id: string, groupId: string | undefined) {
    setCharacters((prev) => prev.map((c) => (c.url === id ? { ...c, groupId } : c)));
    stageRef.current?.setCameraGroupId(id, groupId ?? null);
  }
  function toggleGroupMember(myId: string, otherId: string) {
    const myGroupId = getGroupIdOf(myId);
    const otherGroupId = getGroupIdOf(otherId);
    if (myGroupId && otherGroupId === myGroupId) {
      applyGroupIdTo(otherId, undefined);
      if (countGroupMembers(myGroupId) - 1 === 1) {
        // Nhóm chỉ còn lại đúng 1 người — xoá nốt groupId của người cuối, "nhóm 1 người" vô nghĩa.
        const lastChar = characters.find((c) => c.groupId === myGroupId && c.url !== otherId);
        const lastCam = cameraList.find((c) => c.groupId === myGroupId && c.id !== otherId);
        if (lastChar) applyGroupIdTo(lastChar.url, undefined);
        if (lastCam) applyGroupIdTo(lastCam.id, undefined);
      }
      return;
    }
    const groupId = myGroupId ?? `group-${myId}-${Date.now()}`;
    applyGroupIdTo(myId, groupId);
    applyGroupIdTo(otherId, groupId);
  }
  // "Tách nhóm" — rời khỏi nhóm hiện tại của nhân vật/camera đang chọn; nếu chỉ còn lại đúng 1 thành viên
  // thì xoá luôn groupId của thành viên đó (cùng lý do ở toggleGroupMember).
  function leaveGroup(id: string) {
    const gid = getGroupIdOf(id);
    if (!gid) return;
    applyGroupIdTo(id, undefined);
    if (countGroupMembers(gid) - 1 === 1) {
      const lastChar = characters.find((c) => c.groupId === gid && c.url !== id);
      const lastCam = cameraList.find((c) => c.groupId === gid && c.id !== id);
      if (lastChar) applyGroupIdTo(lastChar.url, undefined);
      if (lastCam) applyGroupIdTo(lastCam.id, undefined);
    }
  }

  function handleCharacterMove(url: string, pos: { x: number; y: number }) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, x: pos.x, y: pos.y } : c)));
  }

  function handleCharacterRotate(url: string, rotationY: number) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, rotationY } : c)));
  }
  // THÊM (tính năng "so sánh 3D với ảnh gốc") — ghi nhớ URL ảnh 2D vừa dùng để tạo dáng, gọi ngay sau mỗi
  // lần áp dáng từ ảnh (cả 3 luồng: AI LLM/MediaPipe/Click khớp tay) để nút so sánh biết dùng ảnh nào.
  function setCharacterReferencePhoto(url: string, referencePhotoUrl: string) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, referencePhotoUrl } : c)));
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu "Edit Pose": thêm 2 trục xoay "nằm ngửa" (X) + "nằm nghiêng"
  // (Z)) — lưu lại tương tự handleCharacterRotate, không mất khi dựng lại mannequin.
  function handleCharacterRotateX(url: string, rotationX: number) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, rotationX } : c)));
  }
  function handleCharacterRotateZ(url: string, rotationZ: number) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, rotationZ } : c)));
  }

  // SỬA (phản hồi thật user: "không có chiều lên xuống à" — thêm trục Y nhấc nhân vật khỏi sàn) — lưu
  // lại elevationY để không mất khi dựng lại mannequin (xem PositionedCharacter.elevationY).
  function handleCharacterElevate(url: string, elevationY: number) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, elevationY } : c)));
  }

  // SỬA (phản hồi thật user, gửi ảnh Thanh niên_1 đứng lệch hẳn khỏi path sau khi kéo — xem ghi chú đầy
  // đủ ở LocationPositionStage3D.tsx: PositionedCharacter.pathWorldX/pathWorldZ + onCharacterWorldXZ) —
  // lưu world X/Z TUYỆT ĐỐI khi nhân vật đang bị 1 path (được gán làm đích) kéo đi, KHÔNG qua x2D/y2D như
  // handleCharacterMove bên dưới (vốn CLAMP [0,1], mất thông tin khi path kéo ra ngoài phạm vi lưới chuẩn
  // — chính là root cause khiến nhân vật "giật" sai chỗ mỗi khi effect dựng lại mannequin chạy lại).
  function handleCharacterWorldXZ(url: string, worldX: number, worldZ: number) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, pathWorldX: worldX, pathWorldZ: worldZ } : c)));
  }

  // SỬA (phản hồi thật user, panel thông số nhân vật) — lưu lại tỉ lệ co giãn mới (gõ số ở panel, không
  // có gizmo kéo scale trong khung 3D), tương tự handleCharacterElevate.
  function handleCharacterScale(url: string, scale: { x: number; y: number; z: number }) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, scaleX: scale.x, scaleY: scale.y, scaleZ: scale.z } : c)));
  }
  function handleCharacterShowLabel(url: string, showLabel: boolean) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, showLabel } : c)));
  }
  // SỬA (phản hồi thật user: "khi nhấn vào Original chưa được" — xem ghi chú đầy đủ ở
  // PositionedCharacter.pathFacing bên LocationPositionStage3D.tsx) — lưu LẠI pathFacing vào state cha,
  // cùng pattern handleCharacterShowLabel ở trên — bắt buộc phải qua đây (không chỉ set userData bên
  // trong), nếu không field này mất sạch ngay lần "Dựng lại mannequin" kế tiếp.
  function handleCharacterPathFacing(url: string, facing: "path" | "original") {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, pathFacing: facing } : c)));
  }
  // SỬA (phản hồi thật user: "Original nhân vật không trả về ban đầu") — lưu lại snapshot rotationY chụp
  // lúc path lần đầu can thiệp, cùng pattern handleCharacterPathFacing ở trên.
  function handleCharacterPreFacingRotation(url: string, rotationY: number) {
    setCharacters((prev) => prev.map((c) => (c.url === url && c.preFacingRotationY === undefined ? { ...c, preFacingRotationY: rotationY } : c)));
  }
  // SỬA (phản hồi thật user: "gắn cố định lên path, 1 nút mới kéo ra được") — lưu lại khoá/mở khoá, cùng
  // pattern handleCharacterPathFacing ở trên.
  function handleCharacterPathLocked(url: string, locked: boolean) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, pathLocked: locked } : c)));
  }
  // SỬA (phản hồi thật user, panel thông số nhân vật: "làm luôn Material") — lưu màu tint mới, giống hệt
  // pattern handleCharacterShowLabel — đổi `characters` state là đủ, effect "Dựng lại mannequin" bên
  // LocationPositionStage3D.tsx tự đọc ch.tintColor lại khi dựng lại, không cần callback riêng nào khác.
  function handleCharacterTint(url: string, tintColor: string) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, tintColor } : c)));
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel đồ vật: "Place on object"/"Place on ground"/"Delete prop")
  // — "Đặt xuống sàn" chỉ cần đổi elevationY về 0, y hệt handleCharacterElevate đã có, không cần thêm gì
  // mới. "Đặt lên vật khác" PHẢI nhờ component 3D tự dò (component cha không có quyền truy cập scene
  // Three.js) — gọi qua stageRef (xem LocationPositionStage3DHandle.placeOnObjectBelow).
  function handlePlaceOnGround(url: string) {
    handleCharacterElevate(url, 0);
  }
  // SỬA (phản hồi thật user: gửi video tham khảo topview.ai — "Place on object" giờ bật chế độ chờ, bấm
  // TRÚNG 1 vật trong khung 3D sau đó mới thật sự đặt lên — xem enterPlaceOnObjectPickMode bên
  // LocationPositionStage3D.tsx (banner "Chọn 1 vật... Huỷ (Esc)" tự hiện trong khung 3D).
  function handlePlaceOnObject(url: string) {
    stageRef.current?.enterPlaceOnObjectPickMode(url);
  }

  // THÊM (phản hồi thật user: "có cách nào gắn cho nhân vật đeo túi được không" — xác nhận cần vật thể 3D
  // thật gắn vào xương, "phải xoay theo nhân vật") — gọi stageRef mỗi lần user đổi nhân vật/xương/slider
  // offset, để thấy hiệu ứng NGAY (không cần bấm nút "Áp dụng" riêng) — propUrl ở đây LUÔN LÀ đồ vật đang
  // chọn (selectedChar.url, rawScale=true), characterUrl là NGƯỜI được chọn để đeo.
  function handleAttachPropToCharacter(propUrl: string, characterUrl: string, boneLabel: string, offsetPos: [number, number, number], offsetRotDeg: [number, number, number]) {
    const ok = stageRef.current?.attachPropToCharacter(propUrl, characterUrl, boneLabel, offsetPos, offsetRotDeg);
    if (!ok) return;
    setPropAttachedTargetUrl(characterUrl);
    setPropAttachBoneLabel(boneLabel);
    setPropAttachOffsetPos(offsetPos);
    setPropAttachOffsetRotDeg(offsetRotDeg);
  }
  function handleDetachProp(propUrl: string) {
    const result = stageRef.current?.detachPropFromCharacter(propUrl);
    setPropAttachedTargetUrl(null);
    if (!result) return;
    // Đồng bộ lại state x/y/rotationY của đồ vật theo ĐÚNG vị trí/góc xoay THẾ GIỚI vừa gỡ ra (xem
    // detachPropFromCharacter — world transform giữ nguyên lúc gỡ) — nếu không, lần "Dựng lại mannequin"
    // tiếp theo (effect bên LocationPositionStage3D, kích hoạt bởi BẤT KỲ thay đổi nào ở `characters`) sẽ
    // đặt lại đồ vật về đúng toạ độ preset CŨ lưu trong state, "giật" khỏi vị trí vừa gỡ.
    setCharacters((prev) =>
      prev.map((c) =>
        c.url === propUrl
          ? { ...c, pathWorldX: result.worldPosition[0], elevationY: result.worldPosition[1], pathWorldZ: result.worldPosition[2], rotationY: result.worldRotationY }
          : c
      )
    );
  }

  // SỬA (phản hồi thật user, panel "Cameras") — "Current view" (azimuthDeg=null) không gọi gì cả, giữ
  // nguyên góc đang xem; các preset còn lại đổi độ sang radian rồi gọi thẳng stageRef.setCameraView.
  function handleApplyCamera(preset: CameraPreset) {
    if (preset.azimuthDeg === null || preset.pitchDeg === null || preset.distance === null) return;
    stageRef.current?.setCameraView(
      (preset.azimuthDeg * Math.PI) / 180,
      (preset.pitchDeg * Math.PI) / 180,
      preset.distance,
      preset.label,
      ((preset.rollDeg ?? 0) * Math.PI) / 180
    );
  }

  // SỬA (phản hồi thật user, panel "Camera moves") — chạy hoạt ảnh chuyển động camera sống trong khung
  // 3D (xem LocationPositionStage3DHandle.playCameraMove) — khác hẳn handleApplyCamera ở trên (đặt GÓC
  // TĨNH), preset này chỉ truyền key, mọi số đo chuyển động nằm cố định bên trong component 3D.
  function handleApplyCameraMove(preset: CameraMovePreset) {
    stageRef.current?.playCameraMove(preset.key);
  }

  // SỬA (phản hồi thật user, panel camera đầy đủ) — 6 hàm dưới đây là callback báo ngược từ
  // LocationPositionStage3D (cùng pattern handleCharacterSelect/handleCharacterTransform ở trên).
  function handleCamerasListChanged(cameras: { id: string; name: string; groupId?: string | null }[]) {
    setCameraList(cameras);
  }
  function handleCameraSelect(id: string | null) {
    selectedCameraIdRef.current = id;
    setSelectedCameraId(id);
    if (!id) setSelectedCameraTransform(null);
    setRenamingCamera(false);
    // SỬA (phản hồi thật user: "camera đã xuất hiện rồi, không nhấn chọn vẫn hiển thị" — camera và nhân
    // vật dùng CHUNG 1 gizmo bên component 3D, chỉ gắn được vào ĐÚNG 1 vật tại 1 thời điểm — chọn 1
    // camera thì chắc chắn KHÔNG còn nhân vật nào đang gắn gizmo nữa, nhưng component 3D không tự báo
    // onCharacterSelect(null) trong trường hợp này) — xoá state nhân vật đang chọn (nếu có) để
    // characterPanelBody không còn giữ panel CŨ/sai lệch phía sau cameraPanelBody.
    if (id) {
      selectedCharacterUrlRef.current = null;
      setSelectedCharacterUrl(null);
      setSelectedTransform(null);
    }
  }
  // Lọc theo ref (không phải state) — cùng lý do handleCharacterTransform: hàm này được gọi từ bên trong
  // 1 effect chỉ chạy lúc mount, giữ closure CŨ nếu đọc trực tiếp state.
  function handleCameraTransform(id: string, t: CameraTransformInfo) {
    if (selectedCameraIdRef.current !== id) return;
    setSelectedCameraTransform(t);
    setLookAtEnabled(t.hasLookAt);
  }
  function handleCameraViewActiveChanged(active: boolean) {
    setCameraViewActive(active);
  }
  function startRenameCamera() {
    if (!selectedCameraInfo) return;
    setCameraRenameDraft(selectedCameraInfo.name);
    setRenamingCamera(true);
  }
  function commitRenameCamera() {
    if (selectedCameraId && cameraRenameDraft.trim()) {
      stageRef.current?.renameCamera(selectedCameraId, cameraRenameDraft.trim());
    }
    setRenamingCamera(false);
  }
  function setCameraPositionX(v: number) {
    if (selectedCameraId) stageRef.current?.setCameraTransform(selectedCameraId, { worldX: v });
  }
  function setCameraPositionY(v: number) {
    if (selectedCameraId) stageRef.current?.setCameraTransform(selectedCameraId, { worldY: v });
  }
  function setCameraPositionZ(v: number) {
    if (selectedCameraId) stageRef.current?.setCameraTransform(selectedCameraId, { worldZ: v });
  }
  function setCameraRotationXDeg(v: number) {
    if (selectedCameraId) stageRef.current?.setCameraTransform(selectedCameraId, { rotationXDeg: v });
  }
  function setCameraRotationYDeg(v: number) {
    if (selectedCameraId) stageRef.current?.setCameraTransform(selectedCameraId, { rotationYDeg: v });
  }
  function setCameraRotationZDeg(v: number) {
    if (selectedCameraId) stageRef.current?.setCameraTransform(selectedCameraId, { rotationZDeg: v });
  }
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Transform" kiểu topview.ai — "làm thông số của
  // path") — gõ số Position/Rotation/Scale trong panel Transform của path, cùng pattern setCameraPosition*
  // ở trên nhưng gọi setPathTransform. SỬA (nhiều path) — luôn áp dụng lên ĐÚNG path đang chọn
  // (selectedPathId), vì panel Transform chỉ hiện khi có 1 path đang chọn (xem pathPanelBody).
  function setPathPositionX(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { positionX: v });
  }
  function setPathPositionY(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { positionY: v });
  }
  function setPathPositionZ(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { positionZ: v });
  }
  function setPathRotationXDeg(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { rotationXDeg: v });
  }
  function setPathRotationYDeg(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { rotationYDeg: v });
  }
  function setPathRotationZDeg(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { rotationZDeg: v });
  }
  function setPathScaleX(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { scaleX: v });
  }
  function setPathScaleY(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { scaleY: v });
  }
  function setPathScaleZ(v: number) {
    if (selectedPathId) stageRef.current?.setPathTransform(selectedPathId, { scaleZ: v });
  }
  function setCameraFocalLength(v: number) {
    if (selectedCameraId) stageRef.current?.setCameraLens(selectedCameraId, { focalLengthMm: v });
  }
  function setCameraAspect(aspect: number) {
    if (selectedCameraId) stageRef.current?.setCameraLens(selectedCameraId, { aspect });
  }
  function setCameraLookAtAxis(axis: "x" | "y" | "z", v: number) {
    if (!selectedCameraId || !selectedCameraTransform) return;
    const point = {
      x: selectedCameraTransform.lookAtX,
      y: selectedCameraTransform.lookAtY,
      z: selectedCameraTransform.lookAtZ,
    };
    point[axis] = v;
    stageRef.current?.setCameraLookAt(selectedCameraId, point);
  }
  function toggleLookAt(enabled: boolean) {
    setLookAtEnabled(enabled);
    if (!selectedCameraId) return;
    if (enabled) {
      // Bật Look-at — mặc định nhắm vào ĐÚNG tâm cảnh (INSPECT_TARGET bên component 3D, world ~{0,0.4,-2.3})
      // làm điểm khởi đầu hợp lý, khách chỉnh lại số sau nếu cần.
      stageRef.current?.setCameraLookAt(selectedCameraId, { x: 0, y: 0.4, z: -2.3 });
    } else {
      stageRef.current?.setCameraLookAt(selectedCameraId, null);
    }
  }
  // SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select target" dropdown — thay
  // vì CHỈ gõ tay X/Y/Z) — chọn 1 nhân vật/camera khác làm đích Look-at, cùng tinh thần setPathTarget ở
  // panel Path (dropdown liệt kê characters + cameraList gộp chung 1 namespace id).
  function setCameraLookAtTargetUrl(targetUrl: string | null) {
    if (!selectedCameraId) return;
    stageRef.current?.setCameraLookAtTarget(selectedCameraId, targetUrl);
  }

  // SỬA (cùng lý do trên) — LocationPositionStage3D báo ngược mỗi khi khách chọn/bỏ chọn 1 nhân vật, để
  // hiện đúng panel thông số bên phải (xem characterPanelBody). Khi bỏ chọn (url=null), xoá luôn
  // selectedTransform để panel không giữ số cũ của nhân vật vừa bỏ chọn.
  function handleCharacterSelect(url: string | null) {
    selectedCharacterUrlRef.current = url;
    setSelectedCharacterUrl(url);
    if (!url) setSelectedTransform(null);
    setRenamingChar(false);
    // SỬA (chỉnh dáng tay IK) — chọn nhân vật khác (hoặc bỏ chọn hẳn) thì tự thoát chế độ "chỉnh dáng tay"
    // của nhân vật CŨ, tránh để lại 2 quả cầu tay cầm lơ lửng vô chủ trong khung 3D lúc đang xem/chọn chỗ
    // khác — cùng tinh thần reset renamingChar ngay phía trên.
    if (poseEditActive) {
      stageRef.current?.exitHandPoseMode();
      setPoseEditActive(false);
    }
    // SỬA (cùng lý do ở handleCameraSelect) — chọn 1 nhân vật thì chắc chắn KHÔNG còn camera nào đang
    // gắn gizmo nữa, xoá state camera đang chọn để cameraPanelBody (ưu tiên cao hơn) không còn hiện SAI.
    if (url) {
      selectedCameraIdRef.current = null;
      setSelectedCameraId(null);
      setSelectedCameraTransform(null);
    }
  }
  // SỬA (cùng panel) — báo toạ độ world/radian/scale THẬT mỗi khung kéo gizmo. Lọc theo
  // selectedCharacterUrlRef (KHÔNG đọc state selectedCharacterUrl trực tiếp) vì hàm này được
  // LocationPositionStage3D gọi từ bên trong 1 effect chỉ chạy lúc mount (deps []) — tham chiếu hàm này nó
  // giữ lại là bản CŨ từ lần render đầu tiên (closure cũ, y hệt handleCharacterMove/handleCharacterElevate
  // ở trên cũng vậy), nên state đọc trực tiếp trong thân hàm sẽ luôn là giá trị lúc mount (thường là
  // null), không bao giờ cập nhật. Đọc qua ref thay vì state tránh được vấn đề này — object ref không đổi
  // theo render, .current luôn là giá trị MỚI NHẤT bất kể bản đóng gói nào đang gọi.
  function handleCharacterTransform(url: string, t: CharacterTransform) {
    if (selectedCharacterUrlRef.current !== url) return;
    setSelectedTransform(t);
  }

  // SỬA (cùng panel, ô Position X/Z) — quy đổi 2 CHIỀU giữa toạ độ world X/Z và x/y chuẩn hoá 0..1 lưu
  // trong PositionedCharacter, dùng CHÍNH XÁC công thức fallback đơn giản (DEPTH_SCALE=2.5) mà
  // LocationPositionStage3D.tsx cũng dùng khi chưa có bảng hiệu chuẩn thật (groundCalib) — component cha
  // này không có quyền truy cập groundCalib (xây dựng nội bộ, bất đồng bộ, từ depthImageUrl/groundMaskUrl)
  // nên chỉ xấp xỉ được tới đây; hướng NGƯỢC LẠI (world -> x/y, dùng lúc gõ số) luôn chỉ xấp xỉ, còn hướng
  // XUÔI (x/y -> world, dùng lúc HIỂN THỊ) không cần tới vì panel đọc thẳng worldX/Y/Z CHÍNH XÁC TUYỆT ĐỐI
  // từ selectedTransform (xem onCharacterTransform) — chỉ lệch nhẹ ngay sau khi gõ số mới vào ô Position
  // X/Z (nếu ảnh nền có groundCalib thật), tự sửa đúng lại ngay khi effect dựng lại mannequin báo
  // transform mới về.
  const WORLD_DEPTH_SCALE_APPROX = 2.5;
  function worldZToNormalizedY(worldZ: number): number {
    const depth = Math.min(5, Math.max(0, -worldZ));
    return horizonY + (1 - horizonY) * (WORLD_DEPTH_SCALE_APPROX / (WORLD_DEPTH_SCALE_APPROX + depth));
  }
  // SỬA (phản hồi thật user, video: "đã gộp nhân vật với xe và kéo xe thì nhân vật bị giật lại vị trí ban
  // đầu") — chiều NGƯỢC của worldZToNormalizedY, cần để tính lại "world Z gần đúng" của MỘT THÀNH VIÊN
  // KHÁC trong nhóm (không phải nhân vật đang chọn, nên không có selectedTransform chính xác cho người
  // đó) từ field x/y chuẩn hoá đang lưu — cùng mức xấp xỉ WORLD_DEPTH_SCALE_APPROX như chiều xuôi.
  function normalizedYToWorldZ(y: number): number {
    const denom = y - horizonY;
    if (denom <= 0.0001) return 0;
    const depth = (WORLD_DEPTH_SCALE_APPROX * (1 - horizonY)) / denom - WORLD_DEPTH_SCALE_APPROX;
    return -Math.min(5, Math.max(0, depth));
  }
  // SỬA (phản hồi thật user, video: "đã gộp nhân vật với xe và kéo xe thì nhân vật bị giật lại vị trí ban
  // đầu") — root cause: gõ số thẳng vào ô Position (setPositionX/Y/Z) chỉ setCharacters cho ĐÚNG 1 nhân
  // vật đang chọn (qua handleCharacterMove/handleCharacterElevate) — khác hẳn kéo gizmo trong khung 3D
  // (LocationPositionStage3D.tsx tự lo lan truyền độ dịch chuyển cho cả nhóm "gộp" nội bộ, xem
  // objectChange/getGroupMemberIds) — ô Position không hề biết gì về groupId, nên thành viên còn lại
  // trong nhóm đứng YÊN tại chỗ cũ, nhìn như bị "bỏ lại"/"giật về vị trí ban đầu" so với nhân vật vừa gõ
  // số dời đi. Tính ĐỘ DỊCH CHUYỂN world (so với worldX/Y/Z CHÍNH XÁC từ selectedTransform — xem ghi chú
  // worldZToNormalizedY phía trên) rồi CỘNG THÊM đúng độ dịch đó cho mọi thành viên khác cùng groupId
  // (chỉ xấp xỉ được cho họ, vì không có selectedTransform chính xác của riêng họ — chấp nhận lệch nhẹ,
  // tự sửa đúng lại ngay khi họ được chọn/dựng lại mannequin kế tiếp, còn hơn đứng yên hẳn tại chỗ).
  function setPositionX(worldX: number) {
    if (!selectedChar) return;
    const oldWorldX = selectedTransform?.worldX ?? (selectedChar.x - 0.5) * 5;
    const deltaX = worldX - oldWorldX;
    const groupId = selectedChar.groupId;
    const myUrl = selectedChar.url;
    setCharacters((prev) =>
      prev.map((c) => {
        if (c.url === myUrl) return { ...c, x: Math.min(1, Math.max(0, worldX / 5 + 0.5)) };
        if (groupId && c.groupId === groupId) {
          const cOldWorldX = (c.x - 0.5) * 5;
          return { ...c, x: Math.min(1, Math.max(0, (cOldWorldX + deltaX) / 5 + 0.5)) };
        }
        return c;
      })
    );
  }
  function setPositionZ(worldZ: number) {
    if (!selectedChar) return;
    const oldWorldZ = selectedTransform?.worldZ ?? normalizedYToWorldZ(selectedChar.y);
    const deltaZ = worldZ - oldWorldZ;
    const groupId = selectedChar.groupId;
    const myUrl = selectedChar.url;
    setCharacters((prev) =>
      prev.map((c) => {
        if (c.url === myUrl) return { ...c, y: worldZToNormalizedY(worldZ) };
        if (groupId && c.groupId === groupId) {
          const cOldWorldZ = normalizedYToWorldZ(c.y);
          return { ...c, y: worldZToNormalizedY(cOldWorldZ + deltaZ) };
        }
        return c;
      })
    );
  }
  function setPositionY(worldY: number) {
    if (!selectedChar) return;
    const oldWorldY = selectedTransform?.worldY ?? (selectedChar.elevationY ?? 0);
    const deltaY = worldY - oldWorldY;
    const groupId = selectedChar.groupId;
    const myUrl = selectedChar.url;
    setCharacters((prev) =>
      prev.map((c) => {
        if (c.url === myUrl) return { ...c, elevationY: worldY };
        if (groupId && c.groupId === groupId) return { ...c, elevationY: (c.elevationY ?? 0) + deltaY };
        return c;
      })
    );
  }
  function setRotationXDeg(deg: number) {
    if (!selectedChar) return;
    handleCharacterRotateX(selectedChar.url, (deg * Math.PI) / 180);
  }
  function setRotationYDeg(deg: number) {
    if (!selectedChar) return;
    handleCharacterRotate(selectedChar.url, (deg * Math.PI) / 180);
  }
  function setRotationZDeg(deg: number) {
    if (!selectedChar) return;
    handleCharacterRotateZ(selectedChar.url, (deg * Math.PI) / 180);
  }
  function setScaleAxis(axis: "x" | "y" | "z", value: number) {
    if (!selectedChar || !selectedTransform) return;
    const safe = Math.max(0.05, value);
    if (scaleLocked) {
      handleCharacterScale(selectedChar.url, { x: safe, y: safe, z: safe });
      return;
    }
    const next = { x: selectedTransform.scaleX, y: selectedTransform.scaleY, z: selectedTransform.scaleZ };
    next[axis] = safe;
    handleCharacterScale(selectedChar.url, next);
  }
  // SỬA (phản hồi thật user, "Facing: Path/Original") — đổi chế độ xoay mặt của nhân vật/camera khi đứng
  // trên path, cùng pattern setScaleAxis ở trên nhưng gọi thẳng stageRef (không cần đọc/ghi state trung
  // gian — giá trị hiện tại luôn đọc từ selectedTransform/selectedCameraTransform.pathFacing, báo ngược
  // qua reportTransform/reportCameraTransform bên trong setPathFacing).
  function setCharacterPathFacing(url: string, facing: "path" | "original") {
    stageRef.current?.setPathFacing(url, facing);
  }
  function setCameraPathFacing(id: string, facing: "path" | "original") {
    stageRef.current?.setPathFacing(id, facing);
  }
  // SỬA (phản hồi thật user: "gắn cố định lên path, 1 nút mới kéo ra được") — cùng pattern setCharacterPathFacing/
  // setCameraPathFacing ở trên.
  function setCharacterPathLocked(url: string, locked: boolean) {
    stageRef.current?.setPathLocked(url, locked);
  }
  function setCameraPathLocked(id: string, locked: boolean) {
    stageRef.current?.setPathLocked(id, locked);
  }
  function startRenameChar() {
    if (!selectedChar) return;
    setRenameDraft(selectedChar.name);
    setRenamingChar(true);
  }
  function commitRenameChar() {
    if (selectedChar && renameDraft.trim()) {
      setCharacters((prev) => prev.map((c) => (c.url === selectedChar.url ? { ...c, name: renameDraft.trim() } : c)));
    }
    setRenamingChar(false);
  }

  // SỬA (phản hồi thật user: "tạo Props") — tách phần "lưới preset + danh sách đã đặt trong cảnh" thành
  // 1 hàm dùng chung, vì tab "Props" cần layout Y HỆT tab "Characters" (chỉ khác tiêu đề + danh sách
  // preset) — characters/props cùng sống chung 1 mảng `characters` state (xem addCharacter/PROP_PRESETS),
  // nên danh sách "Đã đặt trong cảnh" tự động gộp cả người lẫn đồ vật, không cần tách riêng.
  function renderAddItemsPanel(heading: string, addLabel: string, presets: CharacterPreset[], isPropTab = false) {
    return (
      <>
        <h2 className="mb-3 text-sm font-semibold text-zinc-200">{heading}</h2>
        <p className="mb-2 text-xs text-zinc-500">{addLabel}</p>
        {/* THÊM (user: "xuất file .glb khi nào cần chỉnh sửa thì tải lên 3D app") — tải lên LẠI 1 file
            .glb đã xuất trước đó (qua nút ⬇ cạnh tên nhân vật) để tiếp tục chỉnh sửa, KHÔNG qua server
            (blob: URL cục bộ trong trình duyệt, chỉ tồn tại tới khi tải lại trang — khác hẳn trang quản
            trị /admin/character-models vốn lưu công khai cho MỌI người dùng app). */}
        <button
          type="button"
          onClick={() => {
            importAsPropRef.current = isPropTab;
            localModelFileInputRef.current?.click();
          }}
          className="mb-3 w-full rounded-lg border-2 border-dashed border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-400 hover:border-fuchsia-500 hover:text-zinc-200"
        >
          ⬆ Tải lên từ máy (.glb)
        </button>
        <input
          ref={localModelFileInputRef}
          type="file"
          accept=".glb"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) handleImportLocalModelFile(file);
          }}
        />
        {importLocalModelError && <p className="mb-3 text-xs text-red-400">{importLocalModelError}</p>}
        <div className="mb-6 grid grid-cols-2 gap-3">
          {presets.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => addCharacter(preset)}
              className="flex flex-col items-center gap-1.5 overflow-hidden rounded-lg border-2 border-zinc-700 bg-zinc-900 p-2 hover:border-fuchsia-500"
            >
              {preset.thumbUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preset.thumbUrl} alt={preset.label} className="h-24 w-full rounded-lg object-cover object-top" />
              ) : (
                // Model admin thêm riêng, không có ảnh preview dựng sẵn (xem customPresets) — hiện
                // icon người chung làm đại diện, phân biệt bằng màu xoay vòng (CUSTOM_MODEL_COLORS).
                <div
                  className="flex h-24 w-full items-center justify-center rounded-lg text-3xl"
                  style={{ backgroundColor: `${preset.color}33` }}
                >
                  <span style={{ color: preset.color }}>☺</span>
                </div>
              )}
              <span className="text-sm font-medium text-zinc-200">{preset.label}</span>
            </button>
          ))}
        </div>

        {characters.length > 0 && (
          <>
            <p className="mb-2 text-xs text-zinc-500">Đã đặt trong cảnh ({characters.length})</p>
            <ul className="space-y-1.5">
              {characters.map((c) => (
                <li
                  key={c.url}
                  // SỬA: KHÔNG thêm bấm-để-chọn ở đây — LocationPositionStage3D tự quản lý chọn/bỏ chọn
                  // nội bộ (bấm trúng nhân vật trong khung 3D), không nhận "chọn từ xa" qua prop điều
                  // khiển nào cả; bấm ở list này sẽ chỉ đổi panel bên phải mà KHÔNG thật sự gắn gizmo vào
                  // đúng nhân vật đó trong khung 3D — gây lệch trạng thái, số liệu Transform sẽ đứng yên
                  // (không update) vì component 3D không biết gì về lượt "chọn" này. Để dành cho 1 bản vá
                  // sau nếu cần (thêm prop controlled selectedCharacterUrl cho LocationPositionStage3D).
                  className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs ${
                    c.url === selectedCharacterUrl ? "border-fuchsia-500 bg-fuchsia-500/10" : "border-zinc-800 bg-zinc-900/60"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                    <span className="truncate">{c.name}</span>
                  </span>
                  <button type="button" onClick={() => removeCharacter(c.url)} className="shrink-0 text-zinc-500 hover:text-red-400" title="Xoá">
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </>
    );
  }

  // SỬA (phản hồi thật user: "xây dựng tính năng Motions") — danh sách clip animation hiện có trong
  // xbot-male.glb/xbot-female.glb (gắn thêm qua Mixamo + Blender, xem lib loadManModel/motionMixersRef bên
  // LocationPositionStage3D.tsx) — đặt tên tiếng Anh gốc để KHỚP CHÍNH XÁC với clip.name trong file .glb
  // (AnimationMixer.clipAction tra theo tên), chỉ đổi nhãn hiển thị sang tiếng Việt ở đây.
  const MOTION_LABELS: Record<string, string> = {
    Idle: "Đứng yên",
    Walking: "Đi bộ",
    Running: "Chạy",
    Waving: "Vẫy tay",
    "Sitting Idle": "Ngồi",
    Jump: "Nhảy",
    Clapping: "Vỗ tay",
    "Sword Slash": "Múa kiếm",
  };
  // SỬA (phản hồi thật user: "khi nhấp vào Motions là hình ảnh chuyển động hiện ra ngay, không hiện bảng
  // [chưa chọn nhân vật]") — danh sách CỐ ĐỊNH dùng để hiện lưới 8 nút NGAY cả khi chưa chọn nhân vật nào
  // — đúng 8 tên clip của 2 model xbot-male.glb/xbot-female.glb hiện có (xem MOTION_LABELS ở trên), vì mọi
  // preset Nam/Nữ/Thanh niên/Trẻ em hiện tại đều dùng chung 1 trong 2 file này nên luôn khớp. Nếu sau này
  // thêm model nhân vật khác với bộ clip khác, danh sách thật (qua getCharacterMotionNames) vẫn ưu tiên
  // hơn NGAY khi đã chọn đúng nhân vật đó — đây chỉ là giá trị HIỂN THỊ TẠM lúc chưa chọn ai.
  const STATIC_MOTION_NAMES = Object.keys(MOTION_LABELS);
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Flair" của Mixamo) — Trim + Tốc độ + Mirror cho ĐÚNG động
  // tác đang phát của nhân vật đang chọn — reset về mặc định (speed=1, trim 0..100%, mirror tắt) mỗi lần
  // đổi động tác hoặc đổi nhân vật (key = `${characterUrl}|${clipName}`), không giữ tham số cũ dính qua
  // động tác khác (vd chỉnh "Chạy" nhanh gấp đôi rồi đổi sang "Vẫy tay" thì "Vẫy tay" phải phát tốc độ
  // bình thường, không thừa hưởng x2 từ trước).
  const [motionParams, setMotionParams] = useState<{ key: string; speed: number; trimStart: number; trimEnd: number; mirror: boolean } | null>(
    null
  );
  // SỬA (phản hồi thật user: "bấm lại vào nhân vật đang chuyển động thì hiện bảng thông số Tốc độ/Trim/
  // Mirror NỔI ngay cạnh nhân vật trong khung 3D, kéo di chuyển được") — bảng NỔI này render bên trong
  // chính LocationPositionStage3D.tsx (cần vị trí pixel LIVE bám theo nhân vật mỗi khung hình, dùng lại
  // đúng khối chiếu toạ độ world->màn hình sẵn có ở đó), nhưng GIÁ TRỊ (speed/trim/mirror) + hàm áp dụng
  // vẫn phải dùng CHUNG với panel Flair cố định ở sidebar trái bên dưới (2 nơi hiển thị, 1 nguồn state duy
  // nhất, không để 2 panel lệch số nhau) — nên các biến activeMotion/mirrorAvailable/params/applyMotion
  // tách RA KHỎI motionsPanelBody (trước đây nằm trong 1 IIFE riêng chỉ dùng cho sidebar), khai báo Ở ĐÂY
  // để truyền được xuống cả JSX sidebar lẫn props của <LocationPositionStage3D> (xem phía dưới, chỗ render
  // component).
  // SỬA (phản hồi thật user: "của họ là video chuyển động như trong lưới 3D" — xác nhận cách 2, render sống)
  // — model dùng để render thumbnail động: ưu tiên ĐÚNG model của nhân vật đang chọn (khớp hình dạng thật
  // sẽ xuất hiện trong cảnh), chưa chọn ai thì dùng model đầu tiên trong CHARACTER_PRESETS làm mặc định —
  // cả 2 model xbot-male.glb/xbot-female.glb đều có ĐÚNG 8 clip giống nhau (xem STATIC_MOTION_NAMES) nên
  // dùng tạm model nào cũng cho đúng động tác, chỉ khác hình dáng nhân vật hiển thị trong thumbnail.
  const motionThumbModelUrl = selectedChar?.modelUrl ?? CHARACTER_PRESETS[0].modelUrl;
  const motionNames = selectedChar ? stageRef.current?.getCharacterMotionNames(selectedChar.url) ?? [] : STATIC_MOTION_NAMES;
  const activeMotion = selectedChar ? activeMotionByChar[selectedChar.url] ?? null : null;
  const mirrorAvailable = selectedChar ? stageRef.current?.getCharacterMirrorAvailable(selectedChar.url) ?? false : false;
  const motionParamsKey = selectedChar && activeMotion ? `${selectedChar.url}|${activeMotion}` : null;
  // motionParamsKey KHÔNG khớp nghĩa là vừa đổi nhân vật/động tác — dùng mặc định (speed=1, trim 0..1,
  // mirror=false) thay vì giá trị cũ còn sót từ lần chỉnh trước, xem ghi chú ở khai báo motionParams.
  const motionParamsValue =
    motionParams && motionParams.key === motionParamsKey ? motionParams : { key: motionParamsKey ?? "", speed: 1, trimStart: 0, trimEnd: 1, mirror: false };
  const applyMotion = (next: Partial<typeof motionParamsValue>) => {
    if (!selectedChar || !activeMotion || !motionParamsKey) return;
    const merged = { ...motionParamsValue, ...next, key: motionParamsKey };
    setMotionParams(merged);
    stageRef.current?.setCharacterMotion(selectedChar.url, activeMotion, {
      speed: merged.speed,
      trimStart: merged.trimStart,
      trimEnd: merged.trimEnd,
      mirror: merged.mirror,
    });
  };
  // SỬA (phản hồi thật user, gửi ảnh chụp panel Motions sidebar: "bảng điều khiển [bảng nổi trong khung 3D]
  // chưa có nút dừng chuyển động") — nút "Dừng" sidebar (bên dưới, trong motionsPanelBody) gọi logic NÀY
  // TRỰC TIẾP qua onClick riêng của nó (giữ nguyên, không đổi) — tách thêm hàm NÀY để nút "Dừng" MỚI thêm
  // trong bảng nổi (xem onMotionPanelStop, LocationPositionStage3D.tsx) dùng chung ĐÚNG 1 logic, không viết
  // lặp lại 2 lần.
  const handleMotionPanelStop = () => {
    if (!selectedChar) return;
    stageRef.current?.setCharacterMotion(selectedChar.url, null);
    setActiveMotionByChar((prev) => ({ ...prev, [selectedChar.url]: null }));
    setMotionParams(null);
    clearMotionRange(selectedChar.url);
  };
  // SỬA (phản hồi thật user, video mẫu topview.ai kéo-dãn cạnh phải khối Motion) — khởi tạo/xoá khoảng
  // thời gian pill Motion chiếm trên timeline (xem motionRangeByChar) — tách riêng 2 hàm nhỏ để mọi chỗ
  // gán/dừng động tác (onClick lưới Motions, batch spawn AI, "Dừng") đều gọi ĐÚNG 1 chỗ, không lặp lại.
  function setMotionRangeDefault(url: string) {
    setMotionRangeByChar((prev) => ({ ...prev, [url]: { start: 0, end: Math.min(8, timelineEndS) } }));
  }
  function clearMotionRange(url: string) {
    setMotionRangeByChar((prev) => {
      if (!(url in prev)) return prev;
      const next = { ...prev };
      delete next[url];
      return next;
    });
  }
  // SỬA (phản hồi thật user, video mẫu topview.ai: "bấm giữ cạnh phải khối Medium Run rồi kéo qua-lại") —
  // kéo-dãn pill Motion của 1 nhân vật trên timeline, giống hệt kéo dãn clip trong Premiere/CapCut.
  // gridEl = cột lưới thời gian (data-timeline-grid, xem JSX bên dưới) — đo width THẬT của nó lúc BẮT ĐẦU
  // kéo để quy đổi px chuột di chuyển -> giây (totalSAtDragStart cố định suốt lượt kéo, tránh trường hợp
  // hiếm gõ lại ô "End" đúng lúc đang kéo làm lệch tỉ lệ giữa chừng). Tối thiểu 0.2s để pill không co về 0.
  // SỬA (lỗi thật phát hiện qua video user gửi: "kéo cho ngắn lại bị tụt lại nhanh không chỉnh được" —
  // RANH GIỚI THẬT: lần kéo ĐẦU TIÊN (từ mặc định end=8, start=0) tình cờ chạy đúng vì mọi phép tính vô
  // tình trùng khớp, nhưng lần kéo THỨ 2 trở đi (vd đã kéo dài ra 15s trước đó) bấm lại tay cầm thì pill
  // LẬP TỨC co về mức tối thiểu 0.2s ngay cả khi CHƯA kéo chuột đi đâu — root cause: công thức cũ
  // `nextEnd = startS + deltaS` lấy `startS` (LUÔN LÀ 0) làm GỐC để cộng deltaS, thay vì lấy ĐÚNG giá trị
  // `end` HIỆN TẠI của pill lúc bắt đầu kéo — nên mỗi lần bắt đầu kéo MỚI (deltaS=0 lúc vừa bấm chuột),
  // nextEnd luôn bị tính lại THÀNH 0+0=0 rồi kẹp sàn thành 0.2, bất kể pill đang dài bao nhiêu. Fix: nhận
  // thêm currentEndS (= r.motionEnd THẬT tại thời điểm bấm, không phải suy từ startS) làm GỐC cộng deltaS.
  // SỬA (phản hồi thật user, gửi ảnh: "path walk chưa điều chỉnh được" — pill "Path walk" ở hàng Path
  // cũng cần kéo-dãn/kéo-dời được y hệt pill Motion) — tổng quát hoá nhận thêm `setRangeByChar` làm tham
  // số thay vì gọi thẳng setMotionRangeByChar, để dùng CHUNG được cho cả motionRangeByChar (hàng Motion)
  // lẫn pathRangeByChar (hàng Path) — 2 state map ĐỘC LẬP vì 1 nhân vật có thể vừa có Motion vừa có Path
  // cùng lúc, mỗi cái cần khoảng thời gian riêng, không dùng chung 1 map được.
  function beginMotionResize(
    e: React.PointerEvent,
    charUrl: string,
    startS: number,
    currentEndS: number,
    setRangeByChar: React.Dispatch<React.SetStateAction<Record<string, { start: number; end: number }>>>
  ) {
    e.preventDefault();
    e.stopPropagation();
    const gridEl = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-timeline-grid]");
    if (!gridEl) return;
    const gridWidthPx = gridEl.getBoundingClientRect().width;
    const totalSAtDragStart = timelineEndS;
    const startClientX = e.clientX;
    function onMove(ev: PointerEvent) {
      const deltaS = ((ev.clientX - startClientX) / gridWidthPx) * totalSAtDragStart;
      const nextEnd = Math.min(totalSAtDragStart, Math.max(startS + 0.2, currentEndS + deltaS));
      setRangeByChar((prev) => ({ ...prev, [charUrl]: { start: startS, end: nextEnd } }));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }
  // SỬA (phản hồi thật user, video mẫu topview.ai: "cả thanh này có thể di chuyển được" — bấm giữ NGAY
  // THÂN pill "Medium Run" (không phải cạnh phải) rồi kéo qua-lại để DỜI cả khối (start + end cùng dịch
  // CHUNG 1 lượng, giữ nguyên độ dài) — khác hẳn beginMotionResize (chỉ đổi end, đổi độ dài) — giống hệt
  // cách kéo dời 1 clip nguyên khối trong Premiere/CapCut. Kẹp 2 đầu: startS không được âm (0) VÀ endS
  // không được vượt totalSAtDragStart — nếu 1 trong 2 đầu chạm biên thì CẢ KHỐI dừng lại tại biên đó (giữ
  // đúng độ dài durationS, không co giãn khi bị kẹp biên).
  function beginMotionMove(
    e: React.PointerEvent,
    charUrl: string,
    currentStartS: number,
    currentEndS: number,
    setRangeByChar: React.Dispatch<React.SetStateAction<Record<string, { start: number; end: number }>>>
  ) {
    e.preventDefault();
    e.stopPropagation();
    const gridEl = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-timeline-grid]");
    if (!gridEl) return;
    const gridWidthPx = gridEl.getBoundingClientRect().width;
    const totalSAtDragStart = timelineEndS;
    const durationS = currentEndS - currentStartS;
    const startClientX = e.clientX;
    function onMove(ev: PointerEvent) {
      const deltaS = ((ev.clientX - startClientX) / gridWidthPx) * totalSAtDragStart;
      const nextStart = Math.min(totalSAtDragStart - durationS, Math.max(0, currentStartS + deltaS));
      setRangeByChar((prev) => ({ ...prev, [charUrl]: { start: nextStart, end: nextStart + durationS } }));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }
  // SỬA (phản hồi thật user, video mẫu topview.ai: "khi thanh trượt thời gian trượt qua thời gian chuyển
  // động nhân vật phải dừng" — kéo/bấm vào thước giây để scrub playhead) — quy đổi vị trí con trỏ chuột
  // (clientX) trên thước/lưới timeline thành mốc giây, kẹp trong [0, timelineEndS] — dùng chung cho cả
  // bấm 1 phát (onPointerDown) lẫn kéo rê liên tục (onMove trong handleRulerPointerDown).
  function scrubTimelineTo(clientX: number, gridEl: HTMLElement) {
    const rect = gridEl.getBoundingClientRect();
    const frac = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
    setTimelineCurrentS(Math.max(0, Math.min(timelineEndS, frac * timelineEndS)));
  }
  function handleRulerPointerDown(e: React.PointerEvent) {
    // SỬA — hàm này được gắn onPointerDown trực tiếp ở CẢ 2 nơi (thước giây data-timeline-ruler VÀ lưới
    // track data-timeline-grid, 2 cột rộng BẰNG NHAU cùng 1 hàng flex) nên e.currentTarget LUÔN đã đúng là
    // element cần đo width, không cần closest() tìm thêm.
    const gridEl = e.currentTarget as HTMLElement;
    scrubTimelineTo(e.clientX, gridEl);
    function onMove(ev: PointerEvent) {
      scrubTimelineTo(ev.clientX, gridEl);
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }
  // SỬA (cùng lý do trên) — mỗi khi playhead (timelineCurrentS) hoặc khoảng gán động tác thay đổi, đồng bộ
  // LẠI dáng THẬT của từng nhân vật đang có động tác: còn trong khoảng [start,end] của pill Motion thì ghim
  // đúng dáng tại mốc giây đó (seekCharacterMotion, trừ offset start trước khi gửi xuống); ra khỏi khoảng
  // thì gọi lại CHÍNH "Dừng" đã có sẵn (setCharacterMotion(url, null) — đã proven "về dáng đứng mặc định")
  // để dừng hẳn, KHÔNG xoá activeMotionByChar/motionRangeByChar ở cha (chỉ dừng hình ảnh trong khung 3D) —
  // scrub lại vào trong khoảng sẽ tự gọi lại setCharacterMotion(url, clip) để phát lại từ đầu bình thường.
  // SỬA (phản hồi thật user, video mẫu topview.ai: "Render preview" — Current frame cần ghim ĐÚNG dáng/vị
  // trí mọi nhân vật/path tại 1 mốc giây TUỲ CHỌN (không nhất thiết là timelineCurrentS hiện tại) trước khi
  // chụp ảnh xuất ra) — tách phần THÂN của effect dưới thành hàm RIÊNG `seekSceneToTime`, dùng chung cho cả
  // effect (đồng bộ theo playhead khi scrub/Play) LẪN modal Export (ghim tại ĐÚNG "Current frame" người
  // dùng chọn trong dialog, độc lập hẳn với playhead ngoài timeline) — không viết lặp lại 2 lần.
  function seekSceneToTime(timeS: number) {
    for (const c of characters) {
      const motionKey = activeMotionByChar[c.url];
      if (!motionKey) continue;
      const range = motionRangeByChar[c.url];
      if (!range) continue;
      if (timeS >= range.start && timeS <= range.end) {
        stageRef.current?.setCharacterMotion(c.url, motionKey);
        stageRef.current?.seekCharacterMotion(c.url, timeS - range.start);
      } else {
        stageRef.current?.setCharacterMotion(c.url, null);
      }
    }
    // SỬA (phản hồi thật user: "có" — nối tiếp pill "Path walk" với playhead, y hệt Motion) — mỗi path ĐÃ
    // gán đích (pathList[].targetUrl) ghim vị trí nhân vật/camera đó dọc theo path tại ĐÚNG phân số thời
    // gian trong khoảng [start,end] của pill (seekPathMotion tự quy đổi thời gian -> khoảng cách dọc path);
    // ra khỏi khoảng thì ĐỨNG YÊN tại đầu/cuối path (không có "dáng mặc định" như Motion — path không có
    // khái niệm bind pose, nên seekPathMotion tự kẹp t trong [0,1] chứ không gọi gì thêm để "dừng").
    // SỬA (lỗi thật phát hiện qua video user gửi: "không đi trên path" — đích PHỤ có hàng "Path" + pill
    // riêng trên timeline nhưng đứng im, không di chuyển) — root cause: vòng lặp này TRƯỚC ĐÂY chỉ gọi
    // seekPathMotion cho p.targetUrl (đích CHÍNH), quên hẳn p.secondaryTargetUrls (đích PHỤ) — nên đích
    // phụ không bao giờ thực sự được ghim vị trí theo playhead, dù stage (seekPathMotion) đã hỗ trợ sẵn cả
    // 2 loại đích từ lúc làm tính năng "1 path nhiều đích". Giờ gộp CẢ 2 thành 1 danh sách rồi lặp qua
    // từng người, mỗi người đọc ĐÚNG pathRangeByChar của riêng mình (đã đánh theo characterUrl từ trước).
    for (const p of pathList) {
      const allTargets = [p.targetUrl, ...p.secondaryTargetUrls].filter((u): u is string => !!u);
      for (const targetUrl of allTargets) {
        const range = pathRangeByChar[targetUrl] ?? { start: 0, end: Math.min(8, timelineEndS) };
        const durationS = range.end - range.start;
        stageRef.current?.seekPathMotion(targetUrl, timeS - range.start, durationS);
      }
    }
    // THÊM (phản hồi thật user: "làm thật chức năng Timeline" — kéo playhead qua dải "Camera move" phải
    // thấy camera di chuyển đúng quỹ đạo đã chạy) — y hệt cách Motion ghim dáng theo (timeS - range.start),
    // chỉ khác là setCameraSequenceAtTime tính THUẦN TUÝ (không animation), luôn ra đúng 1 kết quả xác định
    // cho cùng 1 mốc giây dù scrub qua lại bao nhiêu lần.
    for (const [cameraId, seq] of Object.entries(cameraSequenceByCam)) {
      stageRef.current?.setCameraSequenceAtTime(cameraId, seq.startPos, seq.startQuat, seq.steps, timeS - seq.start);
    }
    // THÊM (phản hồi thật user: "sao em không làm trên timeline để xem lại" — kéo playhead qua dải "Pose
    // video" phải thấy nhân vật đổi đúng tư thế tại mốc giây đó) — y hệt cách camera scrub: tính dáng nội
    // suy tại ĐÚNG mốc giây (timeS - seq.start) rồi áp thẳng, không chạy hoạt ảnh, xác định
    // (deterministic), scrub qua lại bao nhiêu lần cũng ra đúng 1 kết quả.
    // SỬA (phản hồi thật user — "không phải", rồi làm rõ: VẪN muốn tự động từ video, không tự vẽ tay —
    // "nếu em chọn 8 khung hình thì em phải cho 8 khung hình này trải ra trong đoạn AB đó hiện ngay trên
    // lưới 3D") — khôi phục lại phần tự suy vị trí từ toạ độ hông trong video (đã gỡ nhầm lượt trước do
    // hiểu sai ý), GIỮ NGUYÊN phần chặn cú nhảy do cắt cảnh (cap biên độ mỗi bước — xem
    // extractPoseSequenceFromVideoMediaPipe) để 8 điểm trải đều hợp lý dọc AB, không còn văng ra rìa.
    for (const [charUrl, seq] of Object.entries(poseSequenceByChar)) {
      stageRef.current?.applyEstimatedPoseWhenReady(charUrl, getPoseAtTime(seq.keyframes, timeS - seq.start));
      const { dx } = getHipOffsetAtTime(seq.keyframes, timeS - seq.start);
      // SỬA (user hỏi "làm thế nào để xác định toạ độ nhân vật di chuyển trong video" -> chọn "thử cách
      // 1") — trục Z (xa/gần) giờ lấy từ ĐỘ SÂU THẬT đo bằng fal-ai/imageutils/depth tại đúng điểm hông
      // mỗi khung (xem getDepthOffsetAtTime + route ai-pose-depth), KHÔNG còn dùng proxy "vị trí Y trên
      // khung hình" (dy) nữa — proxy đó bị nhầm lẫn giữa "hông thấp xuống vì cúi người" và "hông thấp
      // xuống vì tiến gần camera", còn độ sâu đo trực tiếp từ ảnh thì không bị nhầm lẫn đó.
      // GIẢ ĐỊNH CẦN KIỂM CHỨNG 1 LẦN (giống mọi quy ước trục khác trong file này): ảnh độ sâu
      // fal-ai/imageutils/depth sáng hơn (giá trị 0..255 cao hơn) = GẦN camera hơn — nếu test thực tế
      // thấy nhân vật tiến/lùi NGƯỢC chiều video gốc, chỉ cần đảo dấu DEPTH_TO_WORLD bên dưới.
      const depthDeltaRaw = getDepthOffsetAtTime(seq.keyframes, timeS - seq.start);
      const DEPTH_TO_WORLD = 5 / 255; // sáng hơn 255 mức xám ~ xê dịch hết cỡ 5 đơn vị world (toàn bộ SPREAD_Z)
      const POSITION_AMPLIFY = 6; // trục X vẫn dùng proxy 2D (chưa có độ sâu riêng cho X) nên vẫn cần khuếch đại
      const nextWorldX = Math.max(-2.5, Math.min(2.5, (seq.baseX + dx * POSITION_AMPLIFY - 0.5) * 5));
      const baseWorldZ = normalizedYToWorldZ(seq.baseY);
      const nextWorldZ = Math.max(-5, Math.min(0, baseWorldZ + depthDeltaRaw * DEPTH_TO_WORLD));
      const current = characters.find((c) => c.url === charUrl);
      const currentWorldX = current?.pathWorldX ?? (current ? (current.x - 0.5) * 5 : nextWorldX);
      const currentWorldZ = current?.pathWorldZ ?? (current ? normalizedYToWorldZ(current.y) : nextWorldZ);
      if (current && (Math.abs(currentWorldX - nextWorldX) > 1e-3 || Math.abs(currentWorldZ - nextWorldZ) > 1e-3)) {
        handleCharacterWorldXZ(charUrl, nextWorldX, nextWorldZ);
      }
    }
  }
  useEffect(() => {
    seekSceneToTime(timelineCurrentS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelineCurrentS, motionRangeByChar, activeMotionByChar, characters, pathList, pathRangeByChar, cameraSequenceByCam, poseSequenceByChar]);
  // SỬA (phản hồi thật user: "nhấp vào nhân vật, góc trên-trái khung 3D hiện nút Motions, bấm vào đó nó
  // sáng lên, xong bấm lại để hoàn thành thì mờ đi" — nút BẬT/TẮT giờ nổi NGAY trong khung 3D (xem
  // LocationPositionStage3D.tsx, tự quản lý bên trong đó), không còn nút riêng trong panel này nữa — chỉ
  // còn LẮNG NGHE báo ngược qua onPoseEditChange để biết lúc nào hiện/ẩn phần "Lưu dáng"/danh sách dáng đã
  // lưu bên dưới, đồng bộ UI "Dừng"/nút động tác active (bật pose-edit tự dừng hẳn clip animation đang
  // phát bên trong enterHandPoseMode).
  const handlePoseEditChange = (active: boolean) => {
    setPoseEditActive(active);
    if (active && selectedChar) {
      setActiveMotionByChar((prev) => ({ ...prev, [selectedChar.url]: null }));
      setMotionParams(null);
    }
  };
  const handleSavePose = () => {
    const name = poseNameDraft.trim();
    if (!selectedChar || !name) return;
    stageRef.current?.saveCurrentPoseAs(selectedChar.url, name);
    setPoseNameDraft("");
  };
  // Áp dáng đã lưu lên nhân vật ĐANG CHỌN — applyCustomPose bên trong cũng tự dừng clip animation đang
  // phát (cùng lý do handleTogglePoseEdit), đồng bộ lại UI y hệt.
  const handleApplyPose = (name: string) => {
    if (!selectedChar) return;
    stageRef.current?.applyCustomPose(selectedChar.url, name);
    setActiveMotionByChar((prev) => ({ ...prev, [selectedChar.url]: null }));
    setMotionParams(null);
  };
  const handleDeletePose = (name: string) => {
    stageRef.current?.deleteCustomPose(name);
  };
  const motionsPanelBody = (
    () => {
      // SỬA (phản hồi thật user: "khi nhấp chuột vào motions là các hình ảnh chuyển động hiện ra ngay,
      // không hiện bảng thông báo [chưa chọn nhân vật] — khi nào người dùng chọn nhân vật nào thì họ sẽ
      // nhấp chuột vào nhân vật đó để chọn") — trước đây tab Motions CHẶN HẲN, chỉ hiện lưới 8 nút sau khi
      // đã chọn 1 nhân vật trong khung 3D — giờ LUÔN hiện lưới 8 nút ngay khi mở tab, kể cả chưa chọn ai
      // (dùng STATIC_MOTION_NAMES — danh sách cố định, vì mọi nhân vật hiện có đều dùng chung 2 model
      // xbot-male.glb/xbot-female.glb nên có ĐÚNG 8 động tác như nhau). Bấm nút lúc CHƯA chọn nhân vật thì
      // không làm gì (xem applyMotion/onClick bên dưới đều guard `if (!selectedChar) return`) — khớp đúng ý
      // user: chọn nhân vật là 1 thao tác RIÊNG (bấm vào nhân vật trong khung 3D), không còn là điều kiện
      // để MỞ ĐƯỢC panel Motions nữa.
      if (selectedChar && motionNames.length === 0) {
        return (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-zinc-500">
            <p className="text-sm">Chưa có động tác</p>
            <p className="text-xs">Nhân vật &quot;{selectedChar.name}&quot; dùng model chưa gắn sẵn animation nào.</p>
          </div>
        );
      }
      return (
        <>
          {/* SỬA (phản hồi thật user: gửi ảnh khoanh đỏ vị trí trong khung 3D + "chuyển vị trí chức năng
              chỉnh dáng toàn thân sang ô màu đỏ") — tiêu đề + hướng dẫn + "Nắm tay"/"Khớp hông"/"Khớp cổ"
              đã chuyển hẳn thành 1 bảng NỔI ngay trong khung 3D (xem LocationPositionStage3D.tsx) — ở đây
              chỉ còn lại ô "Lưu dáng"/danh sách dáng đã lưu, vẫn thuộc sidebar trái như cũ (user không yêu
              cầu dời phần này). */}
          {selectedChar && (
            <section className="mb-4 border-b border-zinc-800 pb-3">
              {poseEditActive && (
                <div className="mt-2 flex gap-1.5">
                  <input
                    type="text"
                    value={poseNameDraft}
                    onChange={(e) => setPoseNameDraft(e.target.value)}
                    placeholder="Đặt tên dáng..."
                    className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleSavePose}
                    disabled={!poseNameDraft.trim()}
                    className="shrink-0 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-200 hover:border-fuchsia-500 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Lưu dáng
                  </button>
                </div>
              )}
              {customPoseNames.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {customPoseNames.map((name) => (
                    <li
                      key={name}
                      className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 text-xs text-zinc-300"
                    >
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => handleApplyPose(name)}>
                        <span className="truncate">{name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePose(name)}
                        className="shrink-0 text-zinc-500 hover:text-red-400"
                        title="Xoá dáng"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <p className="mb-3 text-xs text-zinc-500">
            {selectedChar ? (
              <>Động tác cho &quot;{selectedChar.name}&quot;</>
            ) : (
              "Bấm vào 1 nhân vật trong khung 3D rồi chọn động tác bên dưới"
            )}
          </p>
          <div className="grid grid-cols-2 gap-3">
            {motionNames.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => {
                  if (!selectedChar) return;
                  stageRef.current?.setCharacterMotion(selectedChar.url, name);
                  setActiveMotionByChar((prev) => ({ ...prev, [selectedChar.url]: name }));
                  setMotionParams(null);
                  setMotionRangeDefault(selectedChar.url);
                }}
                className={`flex flex-col items-center gap-1.5 overflow-hidden rounded-lg border-2 p-2 ${
                  activeMotion === name ? "border-fuchsia-500 bg-fuchsia-500/10" : "border-zinc-700 bg-zinc-900 hover:border-fuchsia-500"
                }`}
              >
                <div className="flex h-16 w-full items-center justify-center overflow-hidden rounded-lg bg-zinc-800">
                  <MotionThumbnail modelUrl={motionThumbModelUrl} clipName={name} className="h-full w-full object-contain" />
                </div>
                <span className="text-sm font-medium text-zinc-200">{MOTION_LABELS[name] ?? name}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleMotionPanelStop}
            disabled={!activeMotion}
            className="mt-3 w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            ⏹ Dừng (về dáng đứng mặc định)
          </button>
        </>
      );
    }
  )();

  // SỬA (lỗi thật phát hiện qua console user chụp: "WARNING: Too many active WebGL contexts. Oldest
  // context will be lost." + "THREE.WebGLRenderer: Context Lost." ngay trước lúc màn hình đen — ĐÂY MỚI
  // LÀ nguyên nhân thật của bug "màn hình đen" đeo bám suốt session, không phải race-condition hay
  // preventDefault đã loại trừ trước đó) — hộp render ảnh xem trước này (canvas renderer THỨ 2, xem
  // cameraPreviewMountEl) TRƯỚC ĐÂY được khai báo lặp lại ở 2 CHỖ (rightPanelBody lúc chưa chọn gì VÀ
  // cameraPanelBody lúc đang chọn 1 camera) — dù dùng CHUNG 1 biến JSX, đây vẫn là CÙNG MỘT ĐỐI TƯỢNG
  // REACT ELEMENT gắn vào 2 VỊ TRÍ CÂY JSX KHÁC NHAU (rightPanelBody/cameraPanelBody là 2 fiber khác
  // nhau), nên mỗi lần người dùng CHỌN/BỎ CHỌN 1 camera (chuyển qua lại giữa 2 panel này, xem
  // `cameraPanelBody ?? characterPanelBody ?? rightPanelBody`), React phải GỠ hẳn <div> ở vị trí cũ rồi
  // GẮN MỚI ở vị trí kia — callback ref setCameraPreviewEl nhận null rồi nhận lại phần tử mới, khiến
  // effect mount renderer ở LocationPositionStage3D (dependency [cameraPreviewMountEl]) chạy "dispose cũ +
  // tạo WebGLRenderer MỚI" MỖI LẦN CHỌN/BỎ CHỌN CAMERA. Qua rất nhiều lần chọn/bỏ chọn/vào-thoát camera
  // view trong 1 phiên làm việc dài, số lượng WebGLRenderer tạo ra cộng dồn tới khi CHẠM TRẦN giới hạn
  // context WebGL của trình duyệt (thường ~16) — trình duyệt buộc phải "mất" context CŨ NHẤT để nhường chỗ,
  // và context bị mất đó CHÍNH LÀ renderer của khung 3D CHÍNH, nên toàn bộ khung 3D (lưới + nhân vật + mọi
  // thứ) đen thui vĩnh viễn — đúng khớp mọi mô tả/ảnh chụp user gửi suốt từ đầu.
  // SỬA: hộp preview này giờ CHỈ khai báo + render đúng 1 LẦN DUY NHẤT (xem cameraPreviewSection ngay dưới
  // đây), ở 1 VỊ TRÍ CÂY JSX CỐ ĐỊNH (tách HẲN khỏi `cameraPanelBody ?? characterPanelBody ?? rightPanelBody`,
  // đặt NGAY TRƯỚC chỗ switch đó ở cả 2 nơi render — cột desktop lẫn ngăn kéo di động), nên <div ref=.../>
  // KHÔNG BAO GIỜ bị gỡ/gắn lại chỉ vì người dùng đổi lựa chọn nhân vật/camera nữa — effect mount renderer
  // preview giờ chỉ chạy đúng 1 lần lúc có ≥1 camera trong cảnh, không tích luỹ context thêm nữa dù chọn/bỏ
  // chọn bao nhiêu lần.
  const cameraPreviewBox = (
    <div ref={setCameraPreviewEl} className="aspect-video w-full overflow-hidden rounded-lg border border-zinc-800 bg-black" />
  );
  const cameraPreviewSection = cameraActive ? (
    <section className="mb-5">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Camera preview</h3>
        {cameraViewActive && <span className="text-[10px] font-medium text-fuchsia-400">Camera view active</span>}
      </div>
      {cameraPreviewBox}
      <button
        type="button"
        onClick={() =>
          cameraViewActive
            ? stageRef.current?.exitCameraView()
            : stageRef.current?.enterCameraViewById(selectedCameraId ?? cameraList[0]?.id ?? "")
        }
        className="mt-2 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500 hover:text-fuchsia-400"
      >
        {cameraViewActive ? "⏹ Exit camera view" : "🎥 Enter camera view"}
      </button>
    </section>
  ) : null;

  // Nội dung panel phải (Background/Global lighting/Display) — tách riêng tương tự leftPanelBody.
  const rightPanelBody = (
    <>
      <section className="mb-5">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Background</h3>
        {backgroundUrl ? (
          <div className="space-y-2">
            {/* SỬA (phản hồi thật user: "khi đã chọn ảnh bối cảnh rồi và ảnh đã hiển thị bên phải màn hình
                thì nhân vật hay đồ vật xuất hiện trong lưới 3D đều hiển thị vị trí trong ảnh 2D" — vẽ lại
                chấm vị trí NGAY trên ảnh thumbnail này, không phụ thuộc đã bấm "Dựng 3D" hay chưa (chỉ cần
                CÓ ảnh bối cảnh). `characters` dùng chung cho cả nhân vật người LẪN đồ vật Props (xem
                PROP_PRESETS/rawScale) nên .map() này tự bao phủ "nhân vật hay đồ vật" như user yêu cầu,
                không cần tách riêng 2 loại. object-cover (cũ) CẮT ảnh theo khung h-28 cố định — %x/%y sẽ
                lệch khỏi đúng vị trí thật trên phần bị cắt mất, nên đổi sang để <img> tự co theo ĐÚNG tỉ
                lệ thật (chỉ giới hạn max-h-28 trần trên, không ép w-full) để % luôn khớp đúng. */}
            {/* SỬA (phản hồi thật user, gửi ảnh chấm đánh dấu vượt ra khỏi ảnh: "nhân vật đứng sát lưới 3D
                còn trong 2D điểm đánh dấu vượt ra khỏi ảnh" — xác nhận đúng: x,y lưu trong state vẫn hợp
                lệ trong [0,1], KHÔNG phải lỗi quy đổi toạ độ 3D — lỗi thuần hiển thị ở đây. div bọc
                "relative" trước đây là block, tự giãn HẾT chiều rộng cột sidebar, trong khi <img> bên
                trong (object-contain + max-h-28) với ảnh 16:9 trong cột hẹp sẽ co nhỏ theo ĐÚNG tỉ lệ
                ảnh, hẹp hơn hẳn khung bọc — để lại khoảng trống bên cạnh. Chấm đánh dấu tính % theo kích
                thước KHUNG BỌC (rộng hơn thật), không theo kích thước ẢNH THẬT đang hiển thị, nên bị đẩy
                lệch ra ngoài rìa ảnh thật — càng lệch tỉ lệ khung/ảnh càng rõ. Đổi khung bọc sang
                inline-block để nó tự co khít ĐÚNG kích thước ảnh thật (không còn khoảng trống thừa), % con
                bên trong giờ luôn khớp đúng điểm trên ảnh thật. */}
            <div className="relative inline-block">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={backgroundUrl} alt="" className="max-h-28 max-w-full rounded-lg border border-zinc-800 object-contain" />
              {characters.map((c) => (
                <div
                  key={c.url}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                  style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%` }}
                  title={c.name}
                >
                  <div className="rounded-full border-2 border-white" style={{ width: 10, height: 10, backgroundColor: c.color }} />
                </div>
              ))}
            </div>
            {/* SỬA (phản hồi thật user: "làm thêm nút 1 chọn vị trí 2 dựng 3d 3 đổi ảnh") — 3 nút tách
                riêng đúng thứ tự user mô tả. "Dựng 3D" là nút DUY NHẤT còn gọi AI dựng khối (SAM ground
                mask) — chọn/đổi ảnh giờ chỉ tải ảnh lên, không tự động tốn phí AI nữa. */}
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setSceneViewerOpen(true)}
                className="flex-1 rounded-lg border border-zinc-700 px-2 py-1.5 text-center text-[11px] text-zinc-300 hover:border-fuchsia-500"
              >
                Chọn vị trí
              </button>
              {/* SỬA (phản hồi thật user: "khi mình muốn bỏ chọn SAM hiển thị trong lưới 3D ta nhấn vào
                  nút đã dựng 3D" — bỏ hẳn `disabled` cũ (từng khoá chết nút này sau khi dựng xong) — giờ
                  bấm được MỌI lúc: đang hiện thì tắt, đang ẩn (đã dựng từ trước) thì bật lại tức thì, chưa
                  dựng thì gọi AI — xem đủ 3 nhánh trong handleBuildBlockoutClick. */}
              <button
                type="button"
                onClick={handleBuildBlockoutClick}
                disabled={buildingBlockout}
                className="flex-1 rounded-lg border border-zinc-700 px-2 py-1.5 text-center text-[11px] text-zinc-300 hover:border-fuchsia-500 disabled:cursor-default disabled:opacity-70"
              >
                {buildingBlockout
                  ? "Đang dựng..."
                  : depthImageUrl || groundMaskUrl
                    ? "✅ Đã dựng 3D"
                    : blockoutCacheRef.current
                      ? "Bật lại SAM"
                      : "Dựng 3D"}
              </button>
              <label className="flex-1 cursor-pointer rounded-lg border border-zinc-700 px-2 py-1.5 text-center text-[11px] text-zinc-300 hover:border-fuchsia-500">
                Đổi ảnh
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleBackgroundFile(file);
                  }}
                />
              </label>
            </div>
            {bgError && <p className="text-xs text-red-400">{bgError}</p>}
          </div>
        ) : (
          <label className="block cursor-pointer rounded-lg border border-dashed border-zinc-700 px-3 py-2 text-center text-xs text-zinc-400 hover:border-fuchsia-500 hover:text-zinc-200">
            {bgUploading ? "⏳ Đang tải ảnh lên..." : "Chưa có ảnh bối cảnh — bấm để thêm"}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleBackgroundFile(file);
              }}
            />
          </label>
        )}
      </section>

      <section className="mb-5">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Global lighting</h3>
        {/* SỬA (phản hồi thật user: "khi nhấn vào nút ánh sáng thì phần thông số ánh sáng sẽ hiển thị
            bên phải màn hình... nhấn áp dụng thì ẩn đi" — trước đây bấm nút này mở LightSphereModal như
            1 modal NỔI GIỮA MÀN HÌNH che khung 3D (xem khối render riêng ở cuối file, đã BỎ hẳn). Giờ
            nhúng THẲNG layout="sidebar" của component NGAY TẠI ĐÂY, trong cột phải sẵn có — ẩn nút này đi
            khi đang mở (panel thay chỗ nút), hiện lại nút khi bấm ✕/Áp dụng (cả 2 đều gọi onClose). */}
        {lightModalOpen ? (
          <LightSphereModal
            layout="sidebar"
            initial={lightSettings}
            // SỬA (phản hồi thật user: "khi chỉnh đèn hiệu ứng bóng phải thể hiện ngay trên 3D... sau đó
            // nhấn nút áp dụng") — bơm MỖI thay đổi (kéo đèn/đổi màu/độ sáng/lan toả) thẳng vào
            // previewLightSettings, khung 3D chính áp dụng NGAY (xem prop lightSettings={previewLightSettings
            // ?? lightSettings} ở <LocationPositionStage3D>) — thấy bóng đổi theo thời gian thực trong
            // lúc đang kéo, KHÔNG phải đợi bấm Áp dụng mới biết đúng/sai.
            onPreview={setPreviewLightSettings}
            onClose={() => {
              // Đóng KHÔNG áp dụng — huỷ bỏ mọi thay đổi đang xem thử, khung 3D tự quay lại đúng
              // lightSettings đã lưu trước đó (prop fallback `previewLightSettings ?? lightSettings`).
              setPreviewLightSettings(null);
              setLightModalOpen(false);
            }}
            onApply={(settings) => {
              setLightSettings(settings);
              setPreviewLightSettings(null);
              setLightModalOpen(false);
            }}
          />
        ) : (
          <button
            type="button"
            onClick={() => setLightModalOpen(true)}
            className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-left text-xs text-zinc-300 hover:border-fuchsia-500"
          >
            {lightSettings && lightSettings.length > 0 ? `${lightSettings.length} nguồn sáng đã chỉnh` : "Mặc định — bấm để chỉnh"}
          </button>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Display</h3>
        <label className="flex items-center justify-between py-1.5 text-xs text-zinc-300">
          Character labels
          <input
            type="checkbox"
            checked={characterLabels}
            // SỬA (phản hồi thật user, panel thông số nhân vật thêm toggle "Show label" RIÊNG từng người —
            // xem characterPanelBody) — nút chung này trước đây không đụng gì tới khung 3D (state
            // `characterLabels` không được dùng ở đâu cả, vì chưa có nhãn tên nào thật sự tồn tại). Giờ
            // nhãn tên đã có thật (xem labelSprite ở LocationPositionStage3D.tsx), nút chung này áp dụng
            // HÀNG LOẠT cho MỌI nhân vật đang có trong cảnh + đặt mặc định cho nhân vật thêm MỚI sau đó
            // (xem addCharacter) — bấm 1 nhân vật rồi vào panel riêng vẫn chỉnh LẺ được, không xung đột.
            onChange={(e) => {
              setCharacterLabels(e.target.checked);
              setCharacters((prev) => prev.map((c) => ({ ...c, showLabel: e.target.checked })));
            }}
            className="h-4 w-4 accent-fuchsia-500"
          />
        </label>
      </section>
    </>
  );

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Camera preview/Properties/Transform" kiểu TopView builder
  // — "bên phải màn hình chưa có thông số của nhân vật") — panel THÔNG SỐ NHÂN VẬT, thay thế rightPanelBody
  // khi đang CHỌN 1 nhân vật (xem chỗ render ở dưới). Bỏ phần "Camera preview" (hệ thống chưa có khái niệm
  // nhiều camera/camera đã lưu — xác nhận qua AskUserQuestion, để dành cho tab "Cameras" riêng sau này).
  // Tab "Pose" giữ layout 2 tab đúng ảnh mẫu nhưng để placeholder (thư viện tư thế chưa có, mục "Motions"
  // bên trái vẫn "sắp ra mắt" — cũng đã xác nhận qua AskUserQuestion). "Material" chỉ còn tiêu đề + "Sắp ra
  // mắt" vì nhân vật hiện dùng nguyên vật liệu/texture gốc từ file .glb, chưa có hệ thống đổi vật liệu.
  // SỬA (phản hồi thật user: "tiếp tục làm tiếp thư viện dáng") — tách riêng thành 1 biến TÍNH TRƯỚC thay
  // vì viết ternary lồng ternary thẳng trong JSX của characterPanelBody — lúc viết lồng trực tiếp,
  // Turbopack/SWC báo lỗi parse "Unexpected token" ở tận cuối file (hàng nghìn dòng sau), dù đếm tay ngoặc/
  // dấu ngoặc nhọn đều cân bằng và tsc --noEmit không báo gì — nghi là edge case của parser với ternary lồng
  // sâu kết hợp JSX nhiều dòng, tách biến riêng cho code dễ đọc hơn mà né được luôn.
  // SỬA (phản hồi thật user: "khi mình tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — không cần
  // đặt/chọn nhân vật trước mới dùng được thư viện dáng — bấm 1 dáng lúc CHƯA chọn nhân vật nào sẽ TỰ THÊM
  // đúng model đã tạo ra dáng đó (model_url lưu kèm lúc "Lưu dáng", so khớp với allCharacterPresets) rồi áp
  // dáng lên luôn, dùng applyPoseDataWhenReady vì model .glb của nhân vật vừa thêm tải bất đồng bộ).
  function spawnCharacterAndApplyPose(modelUrl: string | null | undefined, bones: Record<string, [number, number, number, number]>) {
    const preset = allCharacterPresets.find((p) => p.modelUrl === modelUrl) ?? allCharacterPresets[0];
    const newUrl = addCharacter(preset);
    handleCharacterSelect(newUrl);
    stageRef.current?.applyPoseDataWhenReady(newUrl, bones);
  }
  // THÊM (tính năng "tạo dáng từ ảnh") — không có modelUrl gợi ý (ảnh không gắn với 1 model .glb cụ thể
  // nào, khác hẳn dáng lưu sẵn trong thư viện) nên luôn thêm nhân vật đầu tiên trong danh sách preset
  // (mặc định "Nam") khi chưa có ai được chọn — cùng tinh thần spawnCharacterAndApplyPose ở trên.
  async function spawnCharacterAndApplyEstimatedPose(imageUrl: string, angles: EstimatedPose): Promise<string> {
    const newUrl = await spawnCharacterMatchingGender(imageUrl);
    stageRef.current?.applyEstimatedPoseWhenReady(newUrl, angles);
    return newUrl;
  }
  async function handlePosePhotoFile(file: File) {
    setPoseFromPhotoError(null);
    setPoseFromPhotoLoading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const publicUrl = await uploadImageDirect(dataUrl, "/api/outfit-swap/upload", "outfit-swap-uploads");
      const res = await fetch("/api/story-video/ai-pose-estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl: publicUrl, model: poseFromPhotoModel }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Không phân tích được dáng trong ảnh");
      const angles = data as EstimatedPose;
      const bodyYaw = typeof data.bodyYaw === "number" ? data.bodyYaw : 0;
      let charUrl: string;
      if (selectedChar) {
        charUrl = selectedChar.url;
        stageRef.current?.applyEstimatedPose(charUrl, angles);
      } else {
        charUrl = await spawnCharacterAndApplyEstimatedPose(publicUrl, angles);
      }
      // THÊM (phản hồi thật user: "ảnh quay nghiêng nhưng lúc nào dựng cũng chính diện") — xoay TOÀN
      // THÂN nhân vật khớp hướng camera trong ảnh gốc, không chỉ góc khớp — xem ghi chú đầy đủ ở
      // bodyYaw/SYSTEM_PROMPT bên route.
      handleCharacterRotate(charUrl, (bodyYaw * Math.PI) / 180);
      setCharacterReferencePhoto(charUrl, publicUrl);
      // SỬA (phản hồi thật user: "áp dáng xong tay trông thẳng dù số liệu đúng" — xem ghi chú đầy đủ ở
      // focusViewCounteringTwist) — xoay camera về góc luôn nhìn rõ dáng vừa áp, không phụ thuộc
      // spine.twist ngẫu nhiên của từng ảnh, để khách thấy đúng ngay lần đầu không cần tự xoay.
      // SỬA LẦN 2 (lỗi thật user phát hiện: bodyYaw lớn (vd -146°) khiến tay trông như giơ ngang dù số
      // liệu đúng — y hệt lỗi spine.twist cũ nhưng do bodyYaw gây ra) — truyền thêm bodyYaw để camera bù
      // luôn góc xoay toàn thân, không chỉ riêng spine.twist.
      stageRef.current?.focusViewCounteringTwist(angles.spine.twist, bodyYaw);
    } catch (err) {
      setPoseFromPhotoError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setPoseFromPhotoLoading(false);
    }
  }

  // THÊM (phản hồi thật user: "1 tấm hình làm sao tạo thành 1 video giống video gốc được" — xác nhận
  // "có", muốn làm đúng chuyển động liên tục, không chỉ 1 dáng tĩnh) — trích NHIỀU khung hình trải đều
  // theo thời gian (không chỉ 1 khung đầu như bản test trước), gọi ai-pose-estimate RIÊNG cho từng khung
  // (độc lập, không nhớ khung trước — mỗi lượt là 1 lần "nhìn ảnh" mới hoàn toàn), rồi NỘI SUY mượt giữa
  // các dáng liên tiếp theo đúng mốc thời gian thật — tái dùng NGUYÊN công thức góc->xương đã có
  // (applyEstimatedPose), không đụng gì vào LocationPositionStage3D.tsx: chỉ cần tạo ra 1 EstimatedPose
  // TRUNG GIAN (nội suy tuyến tính từng số góc độ) rồi gọi applyEstimatedPose y hệt như dùng 1 dáng tĩnh.
  type PoseKeyframe = { t: number; angles: EstimatedPose; hipScreen?: { x: number; y: number }; depth?: number };
  function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
  }
  function interpolatePose(a: EstimatedPose, b: EstimatedPose, t: number): EstimatedPose {
    return {
      spine: { lean: lerp(a.spine.lean, b.spine.lean, t), bend: lerp(a.spine.bend, b.spine.bend, t), twist: lerp(a.spine.twist, b.spine.twist, t) },
      neck: { lean: lerp(a.neck.lean, b.neck.lean, t), bend: lerp(a.neck.bend, b.neck.bend, t), twist: lerp(a.neck.twist, b.neck.twist, t) },
      armLeft: {
        raise: lerp(a.armLeft.raise, b.armLeft.raise, t),
        outward: lerp(a.armLeft.outward, b.armLeft.outward, t),
        elbowBend: lerp(a.armLeft.elbowBend, b.armLeft.elbowBend, t),
        twist: lerp(a.armLeft.twist, b.armLeft.twist, t),
      },
      armRight: {
        raise: lerp(a.armRight.raise, b.armRight.raise, t),
        outward: lerp(a.armRight.outward, b.armRight.outward, t),
        elbowBend: lerp(a.armRight.elbowBend, b.armRight.elbowBend, t),
        twist: lerp(a.armRight.twist, b.armRight.twist, t),
      },
      legLeft: {
        raise: lerp(a.legLeft.raise, b.legLeft.raise, t),
        outward: lerp(a.legLeft.outward, b.legLeft.outward, t),
        kneeBend: lerp(a.legLeft.kneeBend, b.legLeft.kneeBend, t),
      },
      legRight: {
        raise: lerp(a.legRight.raise, b.legRight.raise, t),
        outward: lerp(a.legRight.outward, b.legRight.outward, t),
        kneeBend: lerp(a.legRight.kneeBend, b.legRight.kneeBend, t),
      },
    };
  }
  function getPoseAtTime(keyframes: PoseKeyframe[], timeS: number): EstimatedPose {
    if (keyframes.length === 1) return keyframes[0].angles;
    const clamped = Math.max(keyframes[0].t, Math.min(keyframes[keyframes.length - 1].t, timeS));
    let i = 0;
    while (i < keyframes.length - 2 && keyframes[i + 1].t < clamped) i++;
    const kA = keyframes[i];
    const kB = keyframes[i + 1];
    const span = kB.t - kA.t || 1;
    const t = (clamped - kA.t) / span;
    return interpolatePose(kA.angles, kB.angles, t);
  }
  // THÊM (phản hồi thật user: "ví dụ model nhẹ hơn chạy CPU được, hoặc có bản host sẵn như MediaPipe
  // Pose chạy ngay trên trình duyệt — không cần server riêng" — xác nhận "ok") — THAY cho cách cũ (gọi
  // AI vision qua OpenRouter đọc dáng từng khung — tốn tiền + chỉ làm nổi vài khung rời rạc do giới hạn
  // chi phí/tốc độ gọi mạng): chạy MediaPipe PoseLandmarker THẲNG trong trình duyệt (WASM, free, không cần server) —
  // cho phép trích DÀY bao nhiêu khung tuỳ ý (mặc định mỗi ~0.15s) vì không còn giới hạn bởi chi phí/tốc
  // độ gọi AI mỗi ảnh nữa, nên nối được chuyển động liên tục đúng cho CẢ các đoạn đầu video (không chỉ
  // đoạn cuối như lúc chỉ có 8 khung). Góc khớp tính bằng toán vector thật (landmarksToEstimatedPose),
  // không hỏi AI đoán góc bằng mắt nữa — vẫn 1 lần cần kiểm chứng dấu trục thực tế (xem ghi chú WORLD_UP
  // trong pose-landmarks-to-angles.ts).
  async function extractPoseSequenceFromVideoMediaPipe(file: File, frameIntervalSec = 0.15): Promise<PoseKeyframe[]> {
    const { PoseLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm"
    );
    const landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
    });
    const url = URL.createObjectURL(file);
    try {
      const video = document.createElement("video");
      video.src = url;
      video.muted = true;
      video.playsInline = true;
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error("Không đọc được video"));
      });
      const duration = video.duration;
      if (!isFinite(duration) || duration <= 0) throw new Error("Video không hợp lệ");
      const frameCount = Math.max(2, Math.round(duration / frameIntervalSec));
      const keyframes: PoseKeyframe[] = [];
      // THÊM (phản hồi thật user: "làm thế nào để xác định toạ độ nhân vật di chuyển trong video" ->
      // chọn "thử cách 1": ước lượng ĐỘ SÂU THẬT từng khung, xem app/api/story-video/ai-pose-depth) —
      // canvas riêng để chụp lại ẢNH THẬT của từng khung hình (khác hẳn <video> PoseLandmarker đang đọc
      // trực tiếp), dùng gửi lên route độ sâu — chỉ chụp cho khung nào có hipScreen hợp lệ, đỡ tốn lượt
      // gọi API cho khung không nhận diện được người.
      const depthCanvas = document.createElement("canvas");
      depthCanvas.width = video.videoWidth;
      depthCanvas.height = video.videoHeight;
      const depthCtx = depthCanvas.getContext("2d");
      const frameCaptures: { index: number; dataUrl: string }[] = [];
      for (let i = 0; i < frameCount; i++) {
        const t = (i / (frameCount - 1)) * duration;
        await new Promise<void>((resolve) => {
          video.onseeked = () => resolve();
          video.currentTime = t;
        });
        // Y hệt lý do đã sửa trong extractVideoFrames: chờ thêm 2 nhịp rAF sau "seeked" để chắc chắn
        // khung hình đã tua tới THẬT SỰ được vẽ lên <video> trước khi đưa cho PoseLandmarker đọc.
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const result = landmarker.detectForVideo(video, Math.round(t * 1000));
        const worldLandmarks = result.worldLandmarks?.[0];
        const screenLandmarks = result.landmarks?.[0];
        // DEBUG TẠM (lỗi thật user báo lại: tay vẫn giơ cao sau khi đã sửa 2 lỗi toán — cần xem SỐ THẬT
        // MediaPipe trả về cho khung này, để biết lỗi còn nằm ở công thức hay ở chính MediaPipe ước lượng
        // sai landmark cho video ngược sáng/silhouette này) — chỉ log khung đầu tiên nhận diện được người,
        // tránh spam console.
        if (i === 0 && worldLandmarks) {
          console.log("[landmark-debug] khung", i, {
            leftShoulder: worldLandmarks[11],
            leftElbow: worldLandmarks[13],
            leftWrist: worldLandmarks[15],
            leftHip: worldLandmarks[23],
            rightShoulder: worldLandmarks[12],
          });
        }
        if (worldLandmarks && worldLandmarks.length >= 29) {
          // hipScreen: toạ độ 2D chuẩn hoá (landmarks thường, KHÁC worldLandmarks) của hông trên khung
          // hình video gốc — dùng để suy ra vị trí nhân vật DI CHUYỂN theo thời gian (xem getHipOffsetAtTime),
          // tách biệt hoàn toàn khỏi worldLandmarks (chỉ dùng cho góc khớp, đã bỏ vị trí tuyệt đối).
          const hipScreen =
            screenLandmarks && screenLandmarks.length >= 25
              ? { x: (screenLandmarks[23].x + screenLandmarks[24].x) / 2, y: (screenLandmarks[23].y + screenLandmarks[24].y) / 2 }
              : undefined;
          const index = keyframes.length;
          keyframes.push({ t, angles: landmarksToEstimatedPose(mediaPipeLandmarksToNamedJoints(worldLandmarks)), hipScreen });
          if (hipScreen && depthCtx) {
            depthCtx.drawImage(video, 0, 0, depthCanvas.width, depthCanvas.height);
            frameCaptures.push({ index, dataUrl: depthCanvas.toDataURL("image/jpeg", 0.7) });
          }
        }
      }
      if (keyframes.length === 0) throw new Error("Không nhận diện được người trong video");
      // Gọi API độ sâu SONG SONG cho mọi khung đã chụp (xong hẳn việc tua video rồi mới gọi mạng, tránh
      // chen vào giữa làm chậm/lệch nhịp seek ở trên) — lỗi 1 khung không chặn các khung khác (vẫn có
      // kết quả, chỉ thiếu depth của riêng khung đó — getDepthOffsetAtTime tự nội suy bỏ qua khung thiếu).
      await Promise.all(
        frameCaptures.map(async ({ index, dataUrl }) => {
          try {
            const hip = keyframes[index].hipScreen;
            if (!hip) return;
            const publicUrl = await uploadImageDirect(dataUrl, "/api/outfit-swap/upload", "outfit-swap-uploads");
            const res = await fetch("/api/story-video/ai-pose-depth", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ imageUrl: publicUrl, x: hip.x, y: hip.y }),
            });
            const data = await res.json();
            if (res.ok && typeof data.depth === "number") keyframes[index].depth = data.depth;
          } catch {
            // Bỏ qua — thiếu depth 1 khung không chặn cả chuỗi, chỉ khung đó không có tín hiệu độ sâu thật.
          }
        })
      );
      // SỬA (lỗi thật user báo: nhân vật văng ra tận rìa lưới, đứng hình ở biên dù đã kẹp world X/Z) —
      // root cause THẬT: video tham khảo của anh có 1 lần CẮT CẢNH giữa chừng (đã xác nhận bằng ffmpeg ở
      // lượt phân tích trước đó trong hội thoại này — ~1.0-1.2s, "chạy trong đồng cỏ" chuyển sang "đứng
      // cạnh hồ") — lúc cắt cảnh, vị trí hông trên khung hình NHẢY đột ngột do bố cục khung hình đổi hẳn,
      // KHÔNG PHẢI vì nhân vật thật sự dịch chuyển nhanh như vậy. Mô hình "cộng dồn độ lệch thô" hiểu lầm
      // cú nhảy này thành 1 bước di chuyển khổng lồ, đẩy nhân vật ra sát rìa và đứng yên luôn ở đó (vì
      // bước nhảy chiếm gần hết quãng đường, phần còn lại sau đó không đáng kể so với nó nữa). Sửa: giới
      // hạn (cap) biên độ lệch MỖI BƯỚC theo tốc độ di chuyển người thật tối đa hợp lý rồi mới cộng dồn —
      // 1 cú nhảy do cắt cảnh sẽ bị cắt bớt gần hết, không còn làm nhân vật văng xa nữa, trong khi chuyển
      // động thật (đi/chạy bình thường, biên độ nhỏ mỗi khung) không bị ảnh hưởng gì.
      const MAX_STEP_PER_FRAME = 0.15; // ~15% khung hình mỗi lần trích — đủ cho chạy nhanh, không đủ cho 1 cú nhảy cắt cảnh toàn khung
      let cumX = 0;
      let cumY = 0;
      let prevRaw: { x: number; y: number } | null = null;
      for (const kf of keyframes) {
        if (!kf.hipScreen) continue;
        if (prevRaw) {
          cumX += Math.max(-MAX_STEP_PER_FRAME, Math.min(MAX_STEP_PER_FRAME, kf.hipScreen.x - prevRaw.x));
          cumY += Math.max(-MAX_STEP_PER_FRAME, Math.min(MAX_STEP_PER_FRAME, kf.hipScreen.y - prevRaw.y));
        }
        prevRaw = kf.hipScreen;
        kf.hipScreen = { x: cumX, y: cumY };
      }
      return keyframes;
    } finally {
      URL.revokeObjectURL(url);
      landmarker.close();
    }
  }
  // THÊM (phản hồi thật user: "có cách nào để mình không phải đánh dấu các khớp thủ công không" — sau khi
  // vừa làm xong "Cách A" click tay thủ công + độ sâu Fal.ai) — PoseLandmarker đã dùng cho VIDEO ở trên
  // (extractPoseSequenceFromVideoMediaPipe) CŨNG chạy được trên 1 ẢNH TĨNH (runningMode "IMAGE" + hàm
  // .detect() thay vì .detectForVideo()) — đây là model thị giác CHUYÊN DÒ KHỚP NGƯỜI (MediaPipe), khác
  // hẳn việc hỏi 1 LLM tổng quát "nhìn ảnh đoán góc bằng mắt" (đó mới là nguồn gốc lỗi "tay luôn sai" đã
  // phân tích) — tự dò được landmark + z (độ sâu ước lượng riêng của chính model, không cần Fal.ai/độ dài
  // xương/giải hệ phương trình gì cả) rồi tái dùng THẲNG landmarksToEstimatedPose (CÙNG hàm pipeline video
  // đang dùng, đã verify) để ra FULL EstimatedPose (spine/neck/tay/chân cùng lúc, nhất quán 1 nguồn, không
  // phải trộn AI LLM (spine/chân) + click thủ công (tay) như Cách A) — 100% tự động, không cần click gì.
  // Độ chính xác tay vẫn PHỤ THUỘC khả năng MediaPipe dò đúng landmark trên ẢNH ĐƠN LẺ (không có nhiều
  // khung liên tiếp để "trung bình hoá" như video) — có thể vẫn sai với ảnh bị che/góc lạ, lúc đó quay lại
  // dùng Cách A (click thủ công) làm phương án dự phòng chính xác hơn.
  async function estimatePoseFromImageMediaPipe(
    file: File
  ): Promise<{ pose: EstimatedPose; bodyYaw: number; visibility: { armLeft: number; armRight: number; legLeft: number; legRight: number } } | null> {
    const { PoseLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
    const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm");
    const landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task",
        delegate: "GPU",
      },
      runningMode: "IMAGE",
      numPoses: 1,
    });
    const url = URL.createObjectURL(file);
    try {
      const img = document.createElement("img");
      img.src = url;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Không đọc được ảnh"));
      });
      const result = landmarker.detect(img);
      const worldLandmarks = result.worldLandmarks?.[0];
      if (!worldLandmarks || worldLandmarks.length < 29) return null;
      // THÊM (phản hồi thật user: "ảnh quay nghiêng nhưng lúc nào dựng cũng chính diện" — xem
      // bodyYawFromShoulders) — tính TOÀN THÂN xoay bao nhiêu so với camera, miễn phí (chỉ cần vai trái/
      // phải đã có sẵn trong worldLandmarks, không cần gọi gì thêm).
      const bodyYaw = bodyYawFromShoulders(worldLandmarks[11], worldLandmarks[12]);
      // THÊM (phản hồi thật user: "ảnh có chân/tay che khuất sẽ bị đoán sai, có cách khắc phục không" —
      // xem computeLimbVisibility) — đọc độ tin cậy MediaPipe tự tính sẵn cho từng chi, để cảnh báo đúng
      // lúc kết quả không đáng tin, thay vì im lặng áp 1 số đoán mù.
      const visibility = computeLimbVisibility(worldLandmarks);
      // SỬA (lỗi thật user phát hiện lặp lại: cùng 1 ảnh/nội dung nhưng độ nén khác (lần cắt từ video,
      // lần export ảnh riêng) khiến "visibility" của legRight dao động quanh ngưỡng — có lần 0.614 (dưới
      // ngưỡng), có lần lại ngay trên 0.7, dù ảnh CHẮC CHẮN không hề thấy chân trong cả 2 lần (ảnh cắt
      // ngang hông) — "visibility" là điểm tin cậy NGỮ NGHĨA của MediaPipe (có thể dao động nhẹ theo
      // nhiễu ảnh), không đủ CHẮC CHẮN cho case biên này. Thêm kiểm tra HÌNH HỌC đáng tin hơn hẳn, không
      // phụ thuộc ngưỡng: nếu chính khớp HÔNG đã nằm sát MÉP DƯỚI khung ảnh thật (toạ độ ảnh 0..1, y gần
      // 1 = gần đáy ảnh) thì chân chắc chắn không thể nằm trong khung hình, bất kể MediaPipe tự tin đoán
      // gối/mắt cá thế nào — đây là THỰC TẾ hình học của khung ảnh, không phải suy đoán.
      const screenLandmarks = result.landmarks?.[0];
      const HIP_NEAR_BOTTOM_EDGE = 0.8;
      if (screenLandmarks) {
        if ((screenLandmarks[23]?.y ?? 0) > HIP_NEAR_BOTTOM_EDGE) visibility.legLeft = 0;
        if ((screenLandmarks[24]?.y ?? 0) > HIP_NEAR_BOTTOM_EDGE) visibility.legRight = 0;
      }
      return { pose: landmarksToEstimatedPose(mediaPipeLandmarksToNamedJoints(worldLandmarks)), bodyYaw, visibility };
    } finally {
      URL.revokeObjectURL(url);
      landmarker.close();
    }
  }
  // Chạy LIVE trong khung 3D chính — y hệt cách playCameraSequence chạy bằng requestAnimationFrame, chỉ
  // khác là gọi applyEstimatedPose (nội suy) mỗi khung hình thay vì set vị trí camera. Dùng bản
  // "WhenReady" (không phải applyEstimatedPose trần) ở MỌI khung hình, không chỉ khung đầu — nhân vật vừa
  // spawn (addCharacter) chưa chắc đã tải xong model kịp lúc rAF đầu tiên chạy, đúng race-condition đã
  // gặp + đã có cơ chế chờ sẵn (xem setCharacterMotionWhenReady) — chi phí gọi lại mỗi khung hình không
  // đáng kể (chỉ 1 lần tra cứu Map khi đã sẵn sàng rồi).
  // SỬA (lỗi thật user báo: "chỉ cho ra 1 hình" khi bấm nút ◀ Khung N/8 ▶ — không hề đổi dáng) — root
  // cause: nhân vật đang có SẴN 1 Motion clip chạy (activeMotionByChar) và Timeline đang "Phát", nên MỖI
  // lần playhead tick (seekSceneToTime, xem useEffect phụ thuộc timelineCurrentS) lại gọi
  // setCharacterMotion/seekCharacterMotion đè NGAY lên dáng tĩnh vừa áp — tốc độ tick (~mỗi khung hình)
  // nhanh hơn nhiều so với mắt người kịp thấy, nên trông như bấm nút không có tác dụng gì. Dừng hẳn
  // Timeline + xoá Motion đang gán cho ĐÚNG nhân vật đó trước khi áp dáng tĩnh, để không ai ghi đè lại.
  function freezeCharacterForPoseDebug(characterUrl: string) {
    setTimelinePlaying(false);
    setActiveMotionByChar((prev) => ({ ...prev, [characterUrl]: null }));
  }
  // THÊM (phản hồi thật user: "nhân vật có cử động chứ không chuyển động" — xác nhận "có", muốn CẢ vị
  // trí nhân vật cũng di chuyển theo đúng video, không chỉ khớp xương cử động tại chỗ) — hipScreen lưu
  // toạ độ 2D chuẩn hoá (0..1, gốc trên-trái) của hông nhân vật trên KHUNG HÌNH VIDEO GỐC tại từng
  // keyframe (lấy từ `landmarks` thường của MediaPipe — khác worldLandmarks, cái đó đã bỏ hẳn vị trí
  // tuyệt đối). Quy ước x/y của hipScreen trùng KHỚP quy ước có sẵn của ch.x/ch.y ("x: trái(0)->phải(1),
  // y: xa(0, gần đỉnh ảnh)->gần(1, gần đáy ảnh)" — xem PositionedCharacter.x/y), nên CHỈ cần cộng dồn độ
  // lệch (hipScreen hiện tại - hipScreen khung đầu) vào đúng x/y nhân vật đang đứng là ra vị trí mới,
  // tái dùng NGUYÊN callback handleCharacterMove đã có sẵn cho việc kéo nhân vật bằng tay — không cần
  // sửa gì bên LocationPositionStage3D.tsx. Đây là ước lượng gần đúng (không phải định vị 3D chính xác
  // như WHAM), không tách riêng được chuyển động "tới/lui" (độ sâu) khỏi chuyển động máy quay thật trong
  // video gốc — đủ dùng cho "nhân vật có di chuyển trông hợp lý", không phải tái dựng quỹ đạo 100% đúng.
  function getHipOffsetAtTime(keyframes: PoseKeyframe[], timeS: number): { dx: number; dy: number } {
    const first = keyframes[0].hipScreen;
    if (!first) return { dx: 0, dy: 0 };
    if (keyframes.length === 1) return { dx: 0, dy: 0 };
    const clamped = Math.max(keyframes[0].t, Math.min(keyframes[keyframes.length - 1].t, timeS));
    let i = 0;
    while (i < keyframes.length - 2 && keyframes[i + 1].t < clamped) i++;
    const kA = keyframes[i];
    const kB = keyframes[i + 1];
    const span = kB.t - kA.t || 1;
    const t = (clamped - kA.t) / span;
    const hipA = kA.hipScreen ?? first;
    const hipB = kB.hipScreen ?? first;
    const hipX = lerp(hipA.x, hipB.x, t);
    const hipY = lerp(hipA.y, hipB.y, t);
    return { dx: hipX - first.x, dy: hipY - first.y };
  }
  // THÊM (phản hồi thật user: "thử cách 1" — ước lượng ĐỘ SÂU THẬT từng khung thay cho đoán từ vị trí 2D)
  // — trả về độ lệch độ sâu (đơn vị xám 0..255, THÔ, chưa quy ra world unit) so với khung ĐẦU TIÊN có
  // depth hợp lệ, nội suy giữa 2 khung lân cận giống hệt getHipOffsetAtTime — bỏ qua (giữ nguyên bằng
  // giá trị khung trước) những khung thiếu depth (API lỗi/timeout riêng khung đó).
  function getDepthOffsetAtTime(keyframes: PoseKeyframe[], timeS: number): number {
    const firstIdx = keyframes.findIndex((k) => typeof k.depth === "number");
    if (firstIdx === -1) return 0;
    const first = keyframes[firstIdx].depth!;
    if (keyframes.length === 1) return 0;
    const clamped = Math.max(keyframes[0].t, Math.min(keyframes[keyframes.length - 1].t, timeS));
    let i = 0;
    while (i < keyframes.length - 2 && keyframes[i + 1].t < clamped) i++;
    const kA = keyframes[i];
    const kB = keyframes[i + 1];
    const span = kB.t - kA.t || 1;
    const t = (clamped - kA.t) / span;
    const depthA = kA.depth ?? first;
    const depthB = kB.depth ?? first;
    return lerp(depthA, depthB, t) - first;
  }
  // THÊM (phản hồi thật user: "sao em không làm trên timeline để xem lại" — xem khai báo
  // poseSequenceByChar) — ghi lại chuỗi dáng vừa chạy thành 1 "dải" thật trên track Transform của đúng
  // nhân vật đó, CÙNG CÁCH registerCameraSequence đã làm cho camera (kể cả việc co/giãn ô "End" Timeline
  // theo đúng độ dài chuỗi + ép các dải Motion/Path khác không tràn ra ngoài).
  function registerPoseSequence(characterUrl: string, keyframes: PoseKeyframe[]) {
    if (keyframes.length === 0) return;
    const start = timelineCurrentS;
    const end = start + keyframes[keyframes.length - 1].t;
    // baseX/baseY phải quy về ĐÚNG vị trí THẬT hiện tại của nhân vật — không đọc thẳng ch.x/ch.y vì
    // field đó có thể ĐANG LỖI THỜI nếu nhân vật từng bị path/pose-sequence trước đó ghi đè qua
    // pathWorldX/pathWorldZ (world tuyệt đối, không đồng bộ ngược lại x/y) — quy đổi WORLD -> normalized
    // (round-trip qua đúng công thức normalizedYToWorldZ/worldZToNormalizedY đang dùng cho panel
    // Position) để base LUÔN khớp vị trí thật, bất kể trước đó nhân vật được đặt bằng cách nào.
    const baseChar = characters.find((c) => c.url === characterUrl);
    const baseWorldX = baseChar ? (baseChar.pathWorldX ?? (baseChar.x - 0.5) * 5) : 0;
    const baseWorldZ = baseChar ? (baseChar.pathWorldZ ?? normalizedYToWorldZ(baseChar.y)) : 0;
    const baseX = baseWorldX / 5 + 0.5;
    const baseY = worldZToNormalizedY(baseWorldZ);
    setPoseSequenceByChar((prev) => ({
      ...prev,
      [characterUrl]: { keyframes, start, end, baseX, baseY },
    }));
    // SỬA (phản hồi thật user: "xoá chấm đỏ đi" — đã xem xong, không cần hiện nữa) — tắt hẳn việc tự vẽ
    // 16 chấm đỏ debug vị trí/độ sâu (đã dùng xong để xác nhận giả thuyết "video tracking-shot" phía
    // trên) — không setPoseDebugPoints nữa, giữ nguyên NO_TEST_POINTS mặc định (ổn định tham chiếu, xem
    // ghi chú ở khai báo NO_TEST_POINTS để không dính lại lỗi "Maximum update depth exceeded").
    // Cùng quy ước như registerCameraSequence: thước Timeline tự khớp đúng độ dài chuỗi vừa tạo (có thể
    // co lại chứ không chỉ nới rộng), tránh để lại giá trị cũ không liên quan.
    const newTimelineEndS = Math.max(1, Math.ceil(end));
    setTimelineEndS(newTimelineEndS);
    setMotionRangeByChar((prev) => {
      const next = { ...prev };
      for (const url in next) {
        if (next[url].end > newTimelineEndS) next[url] = { ...next[url], end: Math.max(next[url].start, newTimelineEndS) };
      }
      return next;
    });
    setPathRangeByChar((prev) => {
      const next = { ...prev };
      for (const url in next) {
        if (next[url].end > newTimelineEndS) next[url] = { ...next[url], end: Math.max(next[url].start, newTimelineEndS) };
      }
      return next;
    });
  }

  const poseLibraryDatabaseBody =
    libraryPoses.length === 0 ? (
      <div className="flex h-40 flex-col items-center justify-center gap-1 text-center text-zinc-500">
        <p className="text-sm">Chưa có dáng nào</p>
        <p className="text-xs">Admin lưu dáng vào database (trang &quot;/admin/poses&quot;) sẽ hiện ở đây.</p>
      </div>
    ) : (
      <div className="grid grid-cols-2 gap-2">
        {libraryPoses.map((pose) => (
          <button
            key={pose.id}
            type="button"
            onClick={() => {
              if (selectedChar) {
                stageRef.current?.applyPoseData(selectedChar.url, pose.pose_data);
              } else {
                spawnCharacterAndApplyPose(pose.model_url, pose.pose_data);
              }
            }}
            className="truncate rounded-lg border-2 border-zinc-700 bg-zinc-900 px-2 py-2.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500"
            title={pose.name}
          >
            {pose.name}
          </button>
        ))}
      </div>
    );

  // SỬA (phản hồi thật user: "1 là vào nơi chứa trong máy") — đọc 1 file .json khách tự chọn (đúng file đã
  // tải xuống qua nút "Lưu dáng" trong khung 3D, format {name, bones}) rồi áp THẲNG lên nhân vật đang chọn
  // — không lưu lại vào đâu cả, chỉ áp dụng 1 lần (khách muốn dùng lại nhiều lần thì chọn lại đúng file đó
  // lần sau).
  const poseLibraryLocalBody = (
    <div className="flex h-40 flex-col items-center justify-center gap-2 text-center text-zinc-500">
      <p className="text-xs">Chọn file .json đã tải xuống từ nút &quot;Lưu dáng&quot; trong khung 3D — áp lên nhân vật đang chọn, hoặc tự thêm nhân vật mới nếu chưa chọn ai.</p>
      <button
        type="button"
        onClick={() => localPoseFileInputRef.current?.click()}
        className="rounded-lg border-2 border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500"
      >
        Chọn file trên máy...
      </button>
      {localPoseError && <p className="text-xs text-red-400">{localPoseError}</p>}
      <input
        ref={localPoseFileInputRef}
        type="file"
        accept="application/json"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setLocalPoseError(null);
          try {
            const parsed = JSON.parse(await file.text());
            // SỬA (phản hồi thật user: "phải lưu 2 nhân vật không đúng định dạng" — nút "Lưu" dáng NHÓM
            // (chọn nhiều) tải xuống file .json dạng {name, members: [{characterName, bones}, ...]}, KHÁC
            // với file dáng 1 người {name, bones} — chỗ này trước chỉ hiểu đúng 1 dạng nên luôn báo sai định
            // dạng khi khách chọn lại đúng file nhóm vừa tải) — giờ nhận thêm dạng members: tìm member có
            // characterName KHỚP TÊN nhân vật đang chọn để áp đúng người đó; nếu file chỉ có 1 người thì áp
            // luôn không cần khớp tên; nhiều người mà không ai khớp tên thì báo rõ để khách chọn đúng nhân
            // vật rồi thử lại, thay vì áp nhầm người.
            if (parsed?.bones && typeof parsed.bones === "object") {
              // SỬA (phản hồi thật user: "tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — file dáng
              // 1 người giờ có kèm modelUrl, nên lúc CHƯA chọn nhân vật nào vẫn tự thêm đúng model rồi áp
              // dáng lên được, không bắt buộc phải chọn nhân vật trước nữa.
              if (selectedChar) {
                stageRef.current?.applyPoseData(selectedChar.url, parsed.bones);
              } else {
                spawnCharacterAndApplyPose(parsed.modelUrl, parsed.bones);
              }
              return;
            }
            if (Array.isArray(parsed?.members)) {
              const members = parsed.members as {
                characterName?: string;
                modelUrl?: string;
                bones?: Record<string, [number, number, number, number]>;
              }[];
              // SỬA (phản hồi thật user: "khi có 2 nhân vật không tải lên 3D được" — file dáng NHÓM giờ
              // cũng có modelUrl từng người (xem LocationPositionStage3D.tsx, nút "Lưu" dáng nhóm) — lúc
              // CHƯA chọn nhân vật nào, tự thêm LẦN LƯỢT từng người trong nhóm rồi áp đúng dáng của người đó,
              // giống hệt dáng 1 người, không còn bắt buộc phải có sẵn nhân vật trùng tên nữa.
              if (!selectedChar) {
                for (const m of members) {
                  if (m.bones) spawnCharacterAndApplyPose(m.modelUrl, m.bones);
                }
                return;
              }
              const matched =
                members.find((m) => m.characterName === selectedChar.name) ??
                (members.length === 1 ? members[0] : null);
              if (!matched?.bones) {
                const names = members.map((m) => m.characterName).filter(Boolean).join(", ");
                setLocalPoseError(
                  `File này là dáng NHÓM gồm: ${names || "nhiều người"}. Đổi tên nhân vật "${selectedChar.name}" đang chọn trùng với 1 trong các tên trên rồi chọn lại file.`
                );
                return;
              }
              stageRef.current?.applyPoseData(selectedChar.url, matched.bones);
              return;
            }
            setLocalPoseError("File không đúng định dạng dáng đã tải xuống từ công cụ này.");
          } catch {
            setLocalPoseError("Không đọc được file — kiểm tra lại đúng file .json.");
          }
        }}
      />
    </div>
  );

  // THÊM (tính năng "tạo dáng từ ảnh" — nguồn con thứ 3, bên cạnh "Database"/"Trên máy") — upload 1 ảnh
  // người đang tạo dáng, AI ước lượng góc khớp rồi áp lên nhân vật đang chọn/tự thêm mới, xem
  // handlePosePhotoFile.
  const poseLibraryPhotoBody = (
    <div className="flex h-40 flex-col items-center justify-center gap-2 text-center text-zinc-500">
      {/* SỬA (phản hồi thật user: "tách riêng việc sao chép dáng người từ video để thử nghiệm trước khi
          tích hợp vào đường đi camera" — xác nhận "ok") — chấp nhận CẢ ảnh LẪN video: chọn video thì tự
          trích khung hình ĐẦU TIÊN (cùng mốc ~8.3% video, né khung đen đầu như extractVideoFrames đã
          làm cho camera) rồi chạy TIẾP Y HỆT luồng ảnh cũ (handlePosePhotoFile không đổi gì cả) — test
          độc lập hoàn toàn với tính năng camera, chưa ghép chung vào 1 lượt gọi AI duy nhất. */}
      <p className="text-xs">Tải lên 1 ảnh hoặc video người đang tạo dáng — AI sẽ ước lượng dáng và áp lên nhân vật đang chọn, hoặc tự thêm nhân vật mới nếu chưa chọn ai.</p>
      <select
        value={poseFromPhotoModel}
        onChange={(e) => setPoseFromPhotoModel(e.target.value)}
        disabled={poseFromPhotoLoading}
        className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 disabled:opacity-50"
      >
        {POSE_PHOTO_MODELS.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={poseFromPhotoLoading}
        onClick={() => posePhotoFileInputRef.current?.click()}
        className="rounded-lg border-2 border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500 disabled:opacity-50"
      >
        {poseFromPhotoLoading ? "Đang phân tích dáng..." : "Chọn ảnh/video..."}
      </button>
      {poseFromPhotoError && <p className="text-xs text-red-400">{poseFromPhotoError}</p>}
      <div className="mt-1 border-t border-zinc-800 pt-2">
        <p className="mb-1.5 text-[11px] text-zinc-500">Không muốn click thủ công? Tự động dò khớp (MediaPipe, miễn phí, tức thời):</p>
        <button
          type="button"
          disabled={mediaPipePhotoLoading}
          onClick={() => mediaPipePhotoFileInputRef.current?.click()}
          className="rounded-lg border-2 border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500 disabled:opacity-50"
        >
          {mediaPipePhotoLoading ? "Đang dò khớp..." : "Tự động dò khớp..."}
        </button>
        {mediaPipePhotoError && <p className="mt-1 text-xs text-red-400">{mediaPipePhotoError}</p>}
        {mediaPipeLowConfidenceWarning && <p className="mt-1 text-xs text-amber-400">⚠ {mediaPipeLowConfidenceWarning}</p>}
      </div>
      <input
        ref={mediaPipePhotoFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) await handleMediaPipePhotoFile(file);
        }}
      />
      <div className="mt-1 border-t border-zinc-800 pt-2">
        <p className="mb-1.5 text-[11px] text-zinc-500">Thử nghiệm: model human-mesh-recovery chuyên dụng của Meta (tốn phí nhỏ mỗi lần, cần đăng nhập):</p>
        <button
          type="button"
          disabled={sam3dPhotoLoading}
          onClick={() => sam3dPhotoFileInputRef.current?.click()}
          className="rounded-lg border-2 border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500 disabled:opacity-50"
        >
          {sam3dPhotoLoading ? "Đang phân tích..." : "Thử SAM 3D Body (Meta, thử nghiệm)"}
        </button>
        {sam3dPhotoError && <p className="mt-1 text-xs text-red-400">{sam3dPhotoError}</p>}
      </div>
      <input
        ref={sam3dPhotoFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) await handleSam3dPhotoFile(file);
        }}
      />
      <div className="mt-1 border-t border-zinc-800 pt-2">
        <p className="mb-1.5 text-[11px] text-zinc-500">Tay vẫn sai sau khi tự động dò? Tự click khớp tay chính xác hơn:</p>
        <button
          type="button"
          onClick={() => armClickFileInputRef.current?.click()}
          className="rounded-lg border-2 border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500"
        >
          Click khớp tay trên ảnh...
        </button>
      </div>
      <input
        ref={armClickFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) await handleArmClickFile(file);
        }}
      />
      {selectedChar?.referencePhotoUrl && (
        <div className="mt-1 border-t border-zinc-800 pt-2">
          <p className="mb-1.5 text-[11px] text-zinc-500">Muốn biết dáng 3D có khớp ảnh gốc không? Xoay camera về góc nhìn rõ nhất rồi bấm:</p>
          <select
            value={compareModel}
            onChange={(e) => setCompareModel(e.target.value)}
            disabled={compareLoading}
            className="mb-1.5 block rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 disabled:opacity-50"
          >
            {POSE_PHOTO_MODELS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={compareLoading}
            onClick={handleComparePose}
            className="rounded-lg border-2 border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500 disabled:opacity-50"
          >
            {compareLoading ? "Đang so sánh..." : "So sánh với ảnh gốc"}
          </button>
          {compareError && <p className="mt-1 text-xs text-red-400">{compareError}</p>}
          {compareResult && <p className="mt-2 whitespace-pre-wrap text-xs text-zinc-300">{compareResult}</p>}
          {compareCorrectedPose && (
            <div className="mt-2">
              <button
                type="button"
                onClick={handleApplyCorrectedPose}
                className="rounded-lg border-2 border-fuchsia-600 bg-fuchsia-950/40 px-3 py-1.5 text-xs font-medium text-fuchsia-200 hover:bg-fuchsia-900/50"
              >
                Áp dụng sửa đổi
              </button>
              {compareApplyError && <p className="mt-1 text-xs text-red-400">{compareApplyError}</p>}
            </div>
          )}
        </div>
      )}
      <div className="mt-1 border-t border-zinc-800 pt-2">
        <p className="mb-1.5 text-[11px] text-zinc-500">
          Dò CHUYỂN ĐỘNG từ 1 video (không phải dáng tĩnh) và áp lên nhân vật đang chọn — xử lý tự động trên
          máy chủ GPU riêng, thường mất vài phút tuỳ độ dài video.
        </p>
        <label className="mb-1.5 flex items-center gap-1.5 text-[11px] text-zinc-400">
          <input
            type="checkbox"
            checked={mocapMultiPersonMode}
            onChange={(e) => setMocapMultiPersonMode(e.target.checked)}
            disabled={mocapStatus === "uploading" || mocapStatus === "pending" || mocapStatus === "processing"}
            className="h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-900 accent-fuchsia-500"
          />
          Video có nhiều người (tối đa {MOCAP_MAX_PERSONS}) — +5 credit/người thêm
        </label>
        <button
          type="button"
          disabled={mocapStatus === "uploading" || mocapStatus === "pending" || mocapStatus === "processing"}
          onClick={() => mocapVideoFileInputRef.current?.click()}
          className="rounded-lg border-2 border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-fuchsia-500 disabled:opacity-50"
        >
          {mocapStatus === "uploading"
            ? "Đang tải video lên..."
            : mocapStatus === "pending"
              ? "Đã gửi, đang chờ xử lý..."
              : mocapStatus === "processing"
                ? "Đang xử lý..."
                : "Chọn video chuyển động..."}
        </button>
        {mocapStatus === "done" && !mocapAssignModal && <p className="mt-1 text-xs text-emerald-400">✓ Đã áp chuyển động lên nhân vật</p>}
        {/* mocapStatus==="done" + còn mocapError = cảnh báo "X/Y người không xử lý được" (không phải lỗi job, xem pollMocapJob) — màu hổ phách thay vì đỏ. */}
        {mocapError && <p className={`mt-1 text-xs ${mocapStatus === "done" ? "text-amber-400" : "text-red-400"}`}>{mocapError}</p>}
      </div>
      <input
        ref={mocapVideoFileInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) await handleMocapVideoFile(file);
        }}
      />
      {videoPoseDebug && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setVideoPoseDebug((prev) => {
                if (!prev) return prev;
                const newIndex = Math.max(0, prev.index - 1);
                // SỬA (lỗi thật user báo lại: "khi bấm vào khung hình chỉ cho ra 1 hình" — LẦN 2) — root
                // cause mới: sau khi registerPoseSequence ghi nhân vật này vào poseSequenceByChar,
                // seekSceneToTime (chạy lại mỗi khi activeMotionByChar đổi, xem freezeCharacterForPoseDebug)
                // tự áp NGAY dáng nội suy tại timelineCurrentS HIỆN TẠI, đè lên dáng tĩnh vừa set tay qua
                // applyEstimatedPoseWhenReady — y hệt kiểu đè trước đây nhưng đổi nguồn đè. Fix DỨT ĐIỂM:
                // không tự áp dáng tay nữa, mà dời PLAYHEAD Timeline tới ĐÚNG mốc giây của khung này —
                // seekSceneToTime sẽ tự tính ra CHÍNH XÁC dáng/vị trí của khung đó (nguồn sự thật DUY NHẤT),
                // không còn 2 nơi tranh nhau ghi đè.
                setTimelineCurrentS(prev.start + prev.keyframes[newIndex].t);
                return { ...prev, index: newIndex };
              });
            }}
            disabled={videoPoseDebug.index === 0}
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 hover:border-fuchsia-500 disabled:opacity-30"
          >
            ◀
          </button>
          <span className="text-xs text-zinc-400">
            Khung {videoPoseDebug.index + 1}/{videoPoseDebug.keyframes.length}
          </span>
          <button
            type="button"
            onClick={() => {
              setVideoPoseDebug((prev) => {
                if (!prev) return prev;
                const newIndex = Math.min(prev.keyframes.length - 1, prev.index + 1);
                setTimelineCurrentS(prev.start + prev.keyframes[newIndex].t);
                return { ...prev, index: newIndex };
              });
            }}
            disabled={videoPoseDebug.index === videoPoseDebug.keyframes.length - 1}
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 hover:border-fuchsia-500 disabled:opacity-30"
          >
            ▶
          </button>
        </div>
      )}
      <input
        ref={posePhotoFileInputRef}
        type="file"
        accept="image/*,video/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          if (file.type.startsWith("video/")) {
            // SỬA (phản hồi thật user: "xuất ra timeline" sau khi đã soát qua bản MediaPipe dày khung —
            // không chỉ xem tĩnh từng khung nữa, mà ghi luôn thành 1 dải "Pose video" thật trên Timeline
            // của đúng nhân vật đó, scrub/Play qua lại được y hệt camera sequence (registerPoseSequence).
            // Vẫn giữ nguyên bộ nút "◀ Khung N/8 ▶" (videoPoseDebug) để soát riêng từng khung khi cần.
            setPoseFromPhotoError(null);
            setPoseFromPhotoLoading(true);
            try {
              const keyframes = await extractPoseSequenceFromVideoMediaPipe(file);
              if (keyframes.length === 0) throw new Error("Không đọc được dáng nào từ video");
              const targetUrl = selectedChar ? selectedChar.url : addCharacter(allCharacterPresets[0]);
              if (!selectedChar) handleCharacterSelect(targetUrl);
              stageRef.current?.focusViewCounteringTwist(keyframes[0].angles.spine.twist);
              freezeCharacterForPoseDebug(targetUrl);
              const start = timelineCurrentS;
              registerPoseSequence(targetUrl, keyframes);
              setVideoPoseDebug({ characterUrl: targetUrl, keyframes, index: 0, start });
              // Dời playhead về ĐÚNG đầu chuỗi (khung 0) — seekSceneToTime tự áp dáng/vị trí tại đó, xem
              // ghi chú ở nút ◀▶ bên trên cùng lý do.
              setTimelineCurrentS(start);
            } catch (err) {
              setPoseFromPhotoError(err instanceof Error ? err.message : "Có lỗi xảy ra");
            } finally {
              setPoseFromPhotoLoading(false);
            }
          } else {
            await handlePosePhotoFile(file);
          }
        }}
      />
    </div>
  );

  // SỬA (phản hồi thật user: gửi ảnh "Chọn 1 nhân vật trong khung 3D để áp dáng" + "làm chức năng này" +
  // "chọn file trên máy và database" — tab "Thư viện dáng" (sidebar trái, luôn hiện) trước đây BẮT BUỘC
  // phải ra ngoài khung 3D bấm chọn đúng nhân vật trước mới dùng được, trong khi chính tab này không còn
  // phụ thuộc chuyện có đang xem nhân vật nào — bất tiện vì phải nhảy qua lại 2 nơi) — thêm hẳn 1 DANH SÁCH
  // TÊN nhân vật ngay trong tab này (tái dùng `characters` + `handleCharacterSelect` đã có sẵn, CÙNG hàm mà
  // bấm thẳng vào nhân vật trong khung 3D gọi — chọn ở đây tương đương chọn trong khung 3D, gizmo cũng bật
  // theo), để chọn đích áp dáng ngay tại chỗ cho CẢ "Database" lẫn "Trên máy" mà không cần rời khỏi tab.
  const poseLibraryTargetPicker = (
    <div className="mb-3">
      <p className="mb-1.5 text-[11px] text-zinc-500">Áp dáng cho:</p>
      {characters.length === 0 ? (
        // SỬA (phản hồi thật user: "không cần nhân vật trong 3D vì thư viện dáng là nơi chứa các dáng đã
        // tạo ra, khi nào nhấn vào sẽ tải dáng đã tạo trong thư viện ra lưới 3D" — bấm 1 dáng giờ TỰ THÊM
        // nhân vật đúng model rồi áp lên luôn, không bắt buộc có sẵn nhân vật nào — câu nhắc cũ ("sang tab
        // Characters để thêm trước") không còn đúng nữa, đổi thành mô tả hành vi mới).
        <p className="text-xs text-zinc-500">Chưa đặt nhân vật nào — bấm 1 dáng bên dưới sẽ tự thêm đúng nhân vật rồi áp dáng lên.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {characters.map((c) => (
            <button
              key={c.url}
              type="button"
              onClick={() => handleCharacterSelect(c.url)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                selectedChar?.url === c.url
                  ? "bg-fuchsia-500 text-white"
                  : "border border-zinc-600 text-zinc-300 hover:border-fuchsia-500"
              }`}
            >
              {selectedChar?.url === c.url ? "✓ " : ""}
              {c.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const poseLibraryTabBody = (
    <div>
      {poseLibraryTargetPicker}
      {genderBagDetectionWarning && (
        <p className="mb-3 text-xs text-amber-400">⚠ {genderBagDetectionWarning}</p>
      )}
      <div className="mb-3 flex gap-1.5 text-xs">
        <button
          type="button"
          onClick={() => setPoseSourceTab("database")}
          className={`flex-1 rounded-lg border-2 px-2 py-1.5 font-medium ${
            poseSourceTab === "database" ? "border-fuchsia-500 bg-fuchsia-500/10 text-zinc-100" : "border-zinc-700 text-zinc-500 hover:text-zinc-300"
          }`}
        >
          Database
        </button>
        <button
          type="button"
          onClick={() => setPoseSourceTab("local")}
          className={`flex-1 rounded-lg border-2 px-2 py-1.5 font-medium ${
            poseSourceTab === "local" ? "border-fuchsia-500 bg-fuchsia-500/10 text-zinc-100" : "border-zinc-700 text-zinc-500 hover:text-zinc-300"
          }`}
        >
          Trên máy
        </button>
        <button
          type="button"
          onClick={() => setPoseSourceTab("photo")}
          className={`flex-1 rounded-lg border-2 px-2 py-1.5 font-medium ${
            poseSourceTab === "photo" ? "border-fuchsia-500 bg-fuchsia-500/10 text-zinc-100" : "border-zinc-700 text-zinc-500 hover:text-zinc-300"
          }`}
        >
          Từ ảnh
        </button>
      </div>
      {poseSourceTab === "database" ? poseLibraryDatabaseBody : poseSourceTab === "local" ? poseLibraryLocalBody : poseLibraryPhotoBody}
    </div>
  );

  // Nội dung panel trái (Characters/Props/...) — tách riêng để dùng chung cho cả cột cố định desktop LẪN
  // ngăn kéo toàn màn hình trên di động, không viết 2 lần.
  // SỬA (phản hồi thật user: gửi ảnh khoanh đỏ sidebar trái, "cho nút thư viện dáng nằm ngay dưới nút
  // Character, nút này luôn hiện không cần chọn nhân vật xuất hiện trong lưới 3D mới hiện lên") — trước
  // đây "Thư viện dáng" chỉ là 1 SUB-TAB nằm bên trong panel CỦA RIÊNG 1 nhân vật đang chọn (characterPanelBody,
  // chỉ render khi selectedChar có giá trị) — giờ thêm hẳn 1 MỤC RIÊNG trong sidebar trái (LEFT_TABS, ngay
  // dưới "Characters"), LUÔN hiện bất kể có đang chọn nhân vật nào trong khung 3D hay không — tái dùng
  // ĐÚNG `poseLibraryTabBody` đã có sẵn (đã tự xử lý graceful khi !selectedChar, chỉ nhắc chọn nhân vật
  // trước khi áp dáng chứ không ẩn hẳn panel). Khai báo `leftPanelBody` phải dời XUỐNG đây (sau
  // poseLibraryTabBody) vì giờ nó cần tham chiếu biến đó — JS thực thi các const theo thứ tự trên xuống,
  // đặt trước sẽ gặp lỗi "used before declaration".
  const leftPanelBody =
    activeTab === "characters" ? (
      renderAddItemsPanel("Characters", "Add Characters", allCharacterPresets)
    ) : activeTab === "pose-library" ? (
      poseLibraryTabBody
    ) : activeTab === "props" ? (
      renderAddItemsPanel("Props", "Add Props", PROP_PRESETS, true)
    ) : activeTab === "cameras" ? (
      <>
        <p className="mb-3 text-xs text-zinc-500">All</p>
        <div className="grid grid-cols-2 gap-3">
          {CAMERA_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => handleApplyCamera(preset)}
              className="flex flex-col items-center gap-1.5 overflow-hidden rounded-lg border-2 border-zinc-700 bg-zinc-900 p-2 hover:border-fuchsia-500"
            >
              <div className="flex h-24 w-full items-center justify-center rounded-lg bg-zinc-800 text-3xl text-zinc-400">
                {preset.key === "current" ? "📷" : "🎥"}
              </div>
              <span className="text-sm font-medium text-zinc-200">{preset.label}</span>
            </button>
          ))}
        </div>
      </>
    ) : activeTab === "camera-moves" ? (
      <>
        <p className="mb-3 text-xs text-zinc-500">
          Áp dụng cho camera đang chọn (hoặc camera mới đặt gần nhất nếu chưa chọn)
        </p>
        <div className="grid grid-cols-2 gap-3">
          {CAMERA_MOVE_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => handleApplyCameraMove(preset)}
              className="flex flex-col items-center gap-1.5 overflow-hidden rounded-lg border-2 border-zinc-700 bg-zinc-900 p-2 hover:border-fuchsia-500"
            >
              <div className="flex h-24 w-full items-center justify-center rounded-lg bg-zinc-800 text-3xl text-zinc-400">
                🎬
              </div>
              <span className="text-sm font-medium text-zinc-200">{preset.label}</span>
            </button>
          ))}
        </div>
      </>
    ) : activeTab === "motions" ? (
      motionsPanelBody
    ) : (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-zinc-500">
        <p className="text-sm">Sắp ra mắt</p>
        <p className="text-xs">Mục &quot;{LEFT_TABS.find((t) => t.key === activeTab)?.label}&quot; đang được xây dựng.</p>
      </div>
    );

  // SỬA (phản hồi thật user: "gộp nhân vật" giờ cho gộp CẢ camera) — groupMates giờ gộp tên từ CẢ 2 nguồn
  // (characters + cameraList) khớp cùng groupId, không chỉ lọc characters như trước.
  const groupMates = selectedChar?.groupId
    ? [
        ...characters.filter((c) => c.groupId === selectedChar.groupId && c.url !== selectedChar.url).map((c) => ({ id: c.url, name: c.name })),
        ...cameraList.filter((c) => c.groupId === selectedChar.groupId).map((c) => ({ id: c.id, name: c.name })),
      ]
    : [];
  const characterPanelBody = selectedChar ? (
    <>
      {/* Không có nút "quay lại" riêng ở đây — nút "✕ Bỏ chọn" đã có sẵn trên khung 3D (overlay góc trên-
          trái canvas, xem component LocationPositionStage3D) là nơi DUY NHẤT điều khiển bỏ chọn, tự động
          trả panel này về rightPanelBody qua onCharacterSelect(null) — thêm nút riêng ở đây dễ gây lệch
          trạng thái (panel đổi nhưng gizmo 3D vẫn còn gắn, vì component 3D tự quản lý chọn/bỏ chọn nội bộ,
          không nhận lệnh điều khiển từ bên ngoài). */}
      <div className="mb-4 flex items-center justify-between gap-2">
        {renamingChar ? (
          <input
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={commitRenameChar}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRenameChar();
              if (e.key === "Escape") setRenamingChar(false);
            }}
            className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100 focus:border-fuchsia-500 focus:outline-none"
          />
        ) : (
          <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-zinc-100">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: selectedChar.color }} />
            <span className="truncate">{selectedChar.name}</span>
          </span>
        )}
        {!renamingChar && (
          <div className="flex shrink-0 items-center gap-1">
            {/* THÊM (user hỏi tên gọi thao tác "copy 1 nhân vật" rồi xác nhận làm luôn) — nút "Nhân bản"
                đặt cạnh nút Đổi tên, cùng hàng tên nhân vật đang chọn, xem duplicateCharacter(). */}
            <button
              type="button"
              onClick={() => duplicateCharacter(selectedChar.url)}
              className="text-zinc-400 hover:text-zinc-100"
              title="Nhân bản"
            >
              ⧉
            </button>
            <button type="button" onClick={startRenameChar} className="text-zinc-400 hover:text-zinc-100" title="Đổi tên">
              ✎
            </button>
            {/* THÊM (user: "xuất file .glb khi nào cần chỉnh sửa thì tải lên 3D app") — tải về máy 1 file
                .glb chứa cả mesh/khung xương LẪN mọi chuyển động (kể cả mocap) đang áp cho nhân vật này. */}
            <button
              type="button"
              onClick={() => handleExportCharacterGlb(selectedChar.url)}
              className="text-zinc-400 hover:text-zinc-100"
              title="Xuất nhân vật (.glb)"
            >
              ⬇
            </button>
          </div>
        )}
      </div>
      {exportCharGlbError && <p className="mb-2 text-xs text-red-400">{exportCharGlbError}</p>}

      {/* SỬA (phản hồi thật user: "làm thêm nút gộp nhân vật ngay tại dưới nút tên nhân vật... khi ta
          muốn gộp 2 nhân vật lại với nhau" — xác nhận qua AskUserQuestion: "gộp" = di chuyển/xoay CÙNG
          NHAU như 1 khối cứng (giống group trong Blender/Figma), tách được lại sau — xem groupId trên
          PositionedCharacter + propagation trong objectChange (di chuyển)/applyRingDrag (xoay trục Y) ở
          LocationPositionStage3D.tsx. Đặt NGAY DƯỚI tên nhân vật như user yêu cầu, trước mọi phần khác. */}
      {groupMates.length > 0 && (
        <div className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-2">
          <p className="text-xs text-zinc-300">
            Đang gộp với: <span className="font-medium text-zinc-100">{groupMates.map((c) => c.name).join(", ")}</span>
          </p>
          <button type="button" onClick={() => leaveGroup(selectedChar.url)} className="shrink-0 text-xs text-zinc-500 hover:text-red-400">
            Tách nhóm
          </button>
        </div>
      )}
      <div className="mb-4">
        <p className="mb-1.5 text-[11px] text-zinc-500">
          Gộp nhân vật/camera — chọn thêm để di chuyển/xoay cùng nhau như 1 khối.
        </p>
        {/* SỬA (phản hồi thật user: "gộp nhân vật" giờ cho gộp CẢ camera) — danh sách chip giờ gồm CẢ
            characters khác lẫn cameraList (characterUrl/cameraList.id dùng CHUNG 1 namespace id, xem
            toggleGroupMember mới) — không còn chỉ giới hạn trong characters như trước. */}
        {characters.filter((c) => c.url !== selectedChar.url).length === 0 && cameraList.length === 0 ? (
          <p className="text-xs text-zinc-600">Cần thêm ít nhất 1 nhân vật/camera khác trong cảnh.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {[
              ...characters.filter((c) => c.url !== selectedChar.url).map((c) => ({ id: c.url, name: c.name, groupId: c.groupId })),
              ...cameraList.map((c) => ({ id: c.id, name: c.name, groupId: c.groupId ?? undefined })),
            ].map((c) => {
              const inSameGroup = !!selectedChar.groupId && c.groupId === selectedChar.groupId;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => toggleGroupMember(selectedChar.url, c.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                    inSameGroup ? "bg-fuchsia-500 text-white" : "border border-zinc-600 text-zinc-300 hover:border-fuchsia-500"
                  }`}
                >
                  {inSameGroup ? "✓ " : ""}
                  {c.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* SỬA (phản hồi thật user: "bỏ thư viện dáng bên phải màn hình đi và làm chức năng thư viện dáng
          bên trái màn hình" — "Thư viện dáng" từng là 1 sub-tab TRÙNG LẶP ở đây (panel riêng của 1 nhân
          vật đang chọn, bên phải) VỚI mục "Thư viện dáng" mới thêm hẳn vào sidebar TRÁI (LEFT_TABS, luôn
          hiện, không cần chọn nhân vật) — bỏ hẳn tab-switcher Properties/Thư viện dáng ở đây, panel bên
          phải giờ CHỈ còn đúng 1 nội dung (Properties), tính năng thư viện dáng chỉ còn sống đúng 1 chỗ
          DUY NHẤT ở sidebar trái, dùng chung `poseLibraryTabBody` cho cả 2 lúc trước — giờ chỉ còn dùng ở
          `leftPanelBody`. */}
      <>
          <label className="mb-4 flex items-center justify-between text-xs text-zinc-300">
            Show label
            <input
              type="checkbox"
              checked={selectedChar.showLabel ?? true}
              onChange={(e) => handleCharacterShowLabel(selectedChar.url, e.target.checked)}
              className="h-4 w-4 accent-fuchsia-500"
            />
          </label>

          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Transform</h3>
          </div>

          <div className="mb-3">
            <p className="mb-1 text-[11px] text-zinc-500">Position</p>
            <div className="grid grid-cols-3 gap-1.5">
              <TransformNumberField axis="X" value={selectedTransform?.worldX ?? 0} onCommit={setPositionX} step={0.1} />
              <TransformNumberField axis="Y" value={selectedTransform?.worldY ?? 0} onCommit={setPositionY} step={0.1} />
              <TransformNumberField axis="Z" value={selectedTransform?.worldZ ?? 0} onCommit={setPositionZ} step={0.1} />
            </div>
          </div>

          <div className="mb-3">
            <p className="mb-1 text-[11px] text-zinc-500">Rotation</p>
            <div className="grid grid-cols-3 gap-1.5">
              <TransformNumberField axis="X" value={((selectedTransform?.rotationX ?? 0) * 180) / Math.PI} onCommit={setRotationXDeg} step={1} />
              <TransformNumberField axis="Y" value={((selectedTransform?.rotationY ?? 0) * 180) / Math.PI} onCommit={setRotationYDeg} step={1} />
              <TransformNumberField axis="Z" value={((selectedTransform?.rotationZ ?? 0) * 180) / Math.PI} onCommit={setRotationZDeg} step={1} />
            </div>
          </div>

          <div className="mb-4">
            <div className="mb-1 flex items-center justify-between">
              <p className="text-[11px] text-zinc-500">Scale</p>
              <button
                type="button"
                onClick={() => setScaleLocked((v) => !v)}
                title={scaleLocked ? "Đang khoá tỉ lệ X=Y=Z — bấm để tự do từng trục" : "Đang tự do từng trục — bấm để khoá tỉ lệ"}
                className="text-zinc-400 hover:text-zinc-100"
              >
                {scaleLocked ? "🔒" : "🔓"}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <TransformNumberField axis="X" value={selectedTransform?.scaleX ?? 1} onCommit={(v) => setScaleAxis("x", v)} step={0.05} />
              <TransformNumberField axis="Y" value={selectedTransform?.scaleY ?? 1} onCommit={(v) => setScaleAxis("y", v)} step={0.05} />
              <TransformNumberField axis="Z" value={selectedTransform?.scaleZ ?? 1} onCommit={(v) => setScaleAxis("z", v)} step={0.05} />
            </div>
          </div>

          {/* SỬA (phản hồi thật user, gửi ảnh mẫu "Facing: Path/Original" — "khi đã chọn nhân vật hay
              camera đứng trên path rồi làm chức năng path và original") — chỉ có ý nghĩa khi nhân vật này
              ĐANG được gán làm đích của 1 path (xem pathTargetUrl) — ẩn khi chưa gán đích, tránh toggle vô
              nghĩa hiện sẵn gây khó hiểu. KHÔNG kèm điều kiện pathSelected — bấm chọn nhân vật để xem panel
              này tự động BỎ CHỌN path (xem handlePointerDown bên LocationPositionStage3D.tsx), nên lúc đang
              xem đúng panel cần hiện toggle thì pathSelected luôn false, gán thêm điều kiện đó sẽ ẩn mất
              toggle ngay khi cần dùng nhất. "Path" = tự xoay theo tiếp tuyến path ngay lúc đặt vào điểm
              đầu; "Original" = giữ nguyên hướng xoay đang có.
              */}
          {pathTargetUrl === selectedChar.url && (
            <div className="mb-4 flex items-center justify-between">
              <p className="text-[11px] text-zinc-500">Facing</p>
              <div className="flex items-center gap-1.5">
                <div className="flex overflow-hidden rounded-lg border border-zinc-700">
                  {(["path", "original"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setCharacterPathFacing(selectedChar.url, f)}
                      className={`px-3 py-1 text-xs capitalize ${
                        (selectedTransform?.pathFacing ?? "path") === f
                          ? "bg-fuchsia-500 text-white"
                          : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {f === "path" ? "Path" : "Original"}
                    </button>
                  ))}
                </div>
                {/* SỬA (phản hồi thật user: "đã gán lên path thì gắn cố định — dùng tay cầm kéo ra, buông
                    chuột lại trở về vị trí cũ — làm 1 nút bên cạnh nút Path, chỉ khi nhấn mới kéo ra được")
                    — mặc định khoá (🔒): kéo tay cầm RIÊNG của nhân vật xong buông tay thì tự quay về đúng
                    điểm đầu path. Bấm mở khoá (🔓) thì kéo xong giữ nguyên như bình thường. */}
                <button
                  type="button"
                  onClick={() => setCharacterPathLocked(selectedChar.url, !(selectedTransform?.pathLocked ?? true))}
                  title={(selectedTransform?.pathLocked ?? true) ? "Đang khoá vào path — bấm để mở khoá, kéo tự do" : "Đang mở khoá — bấm để khoá lại vào path"}
                  className="rounded-lg border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:border-fuchsia-500"
                >
                  {(selectedTransform?.pathLocked ?? true) ? "🔒" : "🔓"}
                </button>
              </div>
            </div>
          )}

          {/* SỬA (phản hồi thật user: "làm luôn Material" — hệ thống chưa có kho texture/PBR để làm
              material editor đầy đủ, nên làm đúng mức khả thi nhất: 1 màu TINT nhân đè lên toàn bộ vật
              liệu model (giữ nguyên hoạ tiết/texture gốc, chỉ ngả màu) — xem chỗ áp dụng thật ở
              LocationPositionStage3D.tsx (PositionedCharacter.tintColor). */}
          <div className="border-t border-zinc-800 pt-3">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Material</h3>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={selectedChar.tintColor ?? "#ffffff"}
                onChange={(e) => handleCharacterTint(selectedChar.url, e.target.value)}
                className="h-8 w-10 shrink-0 cursor-pointer rounded border border-zinc-700 bg-zinc-900 p-0.5"
                title="Màu tint — nhân đè lên toàn bộ vật liệu nhân vật"
              />
              <span className="flex-1 text-xs text-zinc-400">
                {selectedChar.tintColor && selectedChar.tintColor.toLowerCase() !== "#ffffff" ? selectedChar.tintColor : "Màu gốc — chưa tint"}
              </span>
              {selectedChar.tintColor && selectedChar.tintColor.toLowerCase() !== "#ffffff" && (
                <button
                  type="button"
                  onClick={() => handleCharacterTint(selectedChar.url, "#ffffff")}
                  className="shrink-0 text-xs text-zinc-500 hover:text-zinc-200"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {TINT_PRESETS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => handleCharacterTint(selectedChar.url, hex)}
                  title={hex}
                  className={`h-6 w-6 rounded-full border-2 ${
                    (selectedChar.tintColor ?? "#ffffff").toLowerCase() === hex ? "border-white" : "border-transparent"
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </div>

          {/* SỬA (phản hồi thật user: "chức năng place on object và place on ground của nhân vật chưa có"
              — trước đây 2 nút này CHỈ hiện cho ĐỒ VẬT (rawScale=true), nhưng logic bên dưới
              (placeOnObjectAt/handleCharacterElevate) vốn đã tổng quát cho MỌI loại (dùng chung
              isCharacterMannequin+characterUrl, xem pickMannequinAt) — đặt nhân vật người lên ghế/bàn hay
              đặt lại xuống sàn cũng hợp lý không kém đồ vật, không có lý do gì giới hạn riêng rawScale.
              Bỏ nút "Delete prop" ra khỏi khối chung này (đổi tên còn đúng nghĩa → riêng cho đồ vật —
              nhân vật người đã có nút Xoá (×) riêng ở danh sách "Đã đặt trong cảnh"). */}
          <div className="mt-4 space-y-2 border-t border-zinc-800 pt-3">
            <button
              type="button"
              onClick={() => handlePlaceOnObject(selectedChar.url)}
              className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500"
            >
              Place on object
            </button>
            <button
              type="button"
              onClick={() => handlePlaceOnGround(selectedChar.url)}
              className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500"
            >
              Place on ground
            </button>
            {selectedChar.rawScale && (
              <button
                type="button"
                onClick={() => removeCharacter(selectedChar.url)}
                className="w-full rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300 hover:bg-red-950/70"
              >
                Delete prop
              </button>
            )}
          </div>

          {/* THÊM (phản hồi thật user: "có cách nào gắn cho nhân vật đeo túi được không" + "phải xoay
              theo nhân vật") — CHỈ hiện cho đồ vật (rawScale=true, vd túi xách) — gắn vào đúng 1 khớp
              xương của 1 nhân vật NGƯỜI đang có trong cảnh, xoay/di chuyển theo đúng tư thế nhân vật đó.
              Trước khi gắn: chọn nhân vật + vị trí khớp. Sau khi gắn: hiện slider chỉnh lệch vị trí/góc
              xoay cục bộ (so với khớp) — xem attachPropToCharacter/LocationPositionStage3D.tsx. */}
          {selectedChar.rawScale && (
            <div className="mt-4 space-y-2 border-t border-zinc-800 pt-3">
              <p className="text-xs font-semibold text-zinc-200">Gắn vào nhân vật</p>
              {!propAttachedTargetUrl ? (
                <>
                  <select
                    value={propPendingTargetUrl ?? ""}
                    onChange={(e) => setPropPendingTargetUrl(e.target.value || null)}
                    className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200"
                  >
                    <option value="">— Chọn nhân vật —</option>
                    {characters
                      .filter((c) => !c.rawScale)
                      .map((c) => (
                        <option key={c.url} value={c.url}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                  <select
                    value={propAttachBoneLabel}
                    onChange={(e) => setPropAttachBoneLabel(e.target.value)}
                    className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200"
                  >
                    <option value="hips">Hông</option>
                    <option value="chest">Ngực</option>
                    <option value="leftShoulder">Vai trái</option>
                    <option value="rightShoulder">Vai phải</option>
                  </select>
                  <button
                    type="button"
                    disabled={!propPendingTargetUrl}
                    onClick={() => {
                      if (propPendingTargetUrl) {
                        handleAttachPropToCharacter(selectedChar.url, propPendingTargetUrl, propAttachBoneLabel, propAttachOffsetPos, propAttachOffsetRotDeg);
                      }
                    }}
                    className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500 disabled:opacity-50"
                  >
                    Gắn
                  </button>
                </>
              ) : (
                <>
                  <p className="text-[11px] text-zinc-500">
                    Đang đeo trên: {characters.find((c) => c.url === propAttachedTargetUrl)?.name ?? "?"}
                  </p>
                  {(["Lệch X", "Lệch Y", "Lệch Z"] as const).map((label, i) => (
                    <label key={label} className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                      <span className="w-14 shrink-0">{label}</span>
                      <input
                        type="range"
                        min={-0.5}
                        max={0.5}
                        step={0.01}
                        value={propAttachOffsetPos[i]}
                        onChange={(e) => {
                          const next: [number, number, number] = [...propAttachOffsetPos];
                          next[i] = Number(e.target.value);
                          setPropAttachOffsetPos(next);
                          if (propAttachedTargetUrl) handleAttachPropToCharacter(selectedChar.url, propAttachedTargetUrl, propAttachBoneLabel, next, propAttachOffsetRotDeg);
                        }}
                        className="w-full flex-1 accent-fuchsia-500"
                      />
                    </label>
                  ))}
                  {(["Xoay X", "Xoay Y", "Xoay Z"] as const).map((label, i) => (
                    <label key={label} className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                      <span className="w-14 shrink-0">{label}</span>
                      <input
                        type="range"
                        min={-180}
                        max={180}
                        step={1}
                        value={propAttachOffsetRotDeg[i]}
                        onChange={(e) => {
                          const next: [number, number, number] = [...propAttachOffsetRotDeg];
                          next[i] = Number(e.target.value);
                          setPropAttachOffsetRotDeg(next);
                          if (propAttachedTargetUrl) handleAttachPropToCharacter(selectedChar.url, propAttachedTargetUrl, propAttachBoneLabel, propAttachOffsetPos, next);
                        }}
                        className="w-full flex-1 accent-fuchsia-500"
                      />
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleDetachProp(selectedChar.url)}
                    className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500"
                  >
                    Gỡ khỏi nhân vật
                  </button>
                </>
              )}
            </div>
          )}
        </>
    </>
  ) : null;

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Apply to / Select target / Select from viewport"
  // của topview.ai — "hãy làm 2 cái này") — panel THAY THẾ rightPanelBody khi đang CHỌN 1 path (bấm trúng
  // đường vẽ đã lưu, xem onPathSelect) — ưu tiên THẤP hơn characterPanelBody (xem thứ tự
  // `cameraPanelBody ?? characterPanelBody ?? pathPanelBody ?? rightPanelBody` bên dưới), vì chọn 1 nhân
  // vật sẽ tự bỏ chọn path (xem handlePointerDown bên LocationPositionStage3D.tsx) nên 2 panel không bao
  // giờ cùng hiện 1 lúc trong thực tế — thứ tự chỉ để chắc chắn, không ảnh hưởng hành vi thường ngày.
  // "Select target" = chọn qua dropdown liệt kê TOÀN BỘ nhân vật đang có trong cảnh (characters, state đã
  // có sẵn ở component này); "Select from viewport" = bấm nút rồi bấm thẳng vào nhân vật trong khung 3D —
  // 2 cách khác nhau để làm CÙNG 1 việc (gán đích), không phải 2 chức năng riêng.
  const pathPanelBody = selectedPathId ? (
    <>
      <div className="mb-4 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-zinc-100">{pathList.find((p) => p.id === selectedPathId)?.name ?? "Path"}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          {/* THÊM (user: "làm nhân bản path và props") — Nhân bản path đang chọn: copy hình dạng, KHÔNG
              copy đích đã gán (xem duplicatePathById) — bấm xong tự chọn path mới luôn, để thấy ngay kết
              quả, giống hành vi "chọn path vừa Save" (selectWholePath) đã quen thuộc. */}
          <button
            type="button"
            onClick={() => {
              const newId = stageRef.current?.duplicatePathById(selectedPathId);
              if (newId) stageRef.current?.selectPathById(newId);
            }}
            className="text-zinc-400 hover:text-zinc-100"
            title="Nhân bản"
          >
            ⧉
          </button>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400">Path</span>
        </div>
      </div>

      {/* SỬA (nhiều path) — list TOÀN BỘ path hiện có, chọn/xoá từng path từ xa (không cần bấm trực tiếp
          trong khung 3D) — cùng kiểu list "Đã đặt trong cảnh" đã có cho Characters/Cameras, nhưng list
          path này click-to-select/delete được thật (xem selectPathById/deletePathById). */}
      {pathList.length > 1 && (
        <section className="mb-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Paths đã vẽ ({pathList.length})</h3>
          <ul className="space-y-1.5">
            {pathList.map((p) => (
              <li
                key={p.id}
                className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs ${
                  p.id === selectedPathId ? "border-fuchsia-500 bg-fuchsia-500/10 text-zinc-100" : "border-zinc-800 bg-zinc-900/60 text-zinc-300"
                }`}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => stageRef.current?.selectPathById(p.id)}
                >
                  <span className="truncate">{p.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() => stageRef.current?.deletePathById(p.id)}
                  className="shrink-0 text-zinc-500 hover:text-red-400"
                  title="Xoá path"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mb-5">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Apply to</h3>
        <p className="mb-1 text-[11px] text-zinc-500">Select target</p>
        <select
          value={pathTargetUrl ?? ""}
          onChange={(e) => selectedPathId && stageRef.current?.setPathTarget(selectedPathId, e.target.value || null)}
          className="mb-2 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
        >
          <option value="">Select object</option>
          {/* SỬA (phản hồi thật user: "nhân vật hay camera, ta chọn cái nào thì cái đó lập tức chuyển đến
              vị trí điểm đầu của path" — trước đây dropdown chỉ liệt kê characters, camera KHÔNG chọn được
              làm đích — characterUrl/cameraList.id dùng CHUNG 1 namespace id (xem findCharacterGroupByUrl/
              findCameraGroup bên LocationPositionStage3D.tsx), nên gộp cả 2 nhóm vào cùng 1 dropdown này). */}
          {characters.length > 0 && (
            <optgroup label="Nhân vật">
              {characters.map((c) => (
                <option key={c.url} value={c.url}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
          {cameraList.length > 0 && (
            <optgroup label="Camera">
              {cameraList.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <button
          type="button"
          onClick={() => selectedPathId && stageRef.current?.enterPathTargetPickMode(selectedPathId)}
          className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500"
        >
          Select from viewport
        </button>
      </section>

      {/* SỬA (phản hồi thật user: "1 path cho phép gán nhiều đích cùng lúc" — xác nhận qua chat: giữ
          NGUYÊN "Select target" ở trên làm đích CHÍNH, thêm khối MỚI này để gán thêm nhân vật/camera KHÁC
          cùng đi dọc path — mỗi người vẫn có hàng "Path" + pill "Path walk" riêng trên timeline, xem
          hasPath ở IIFE dựng tracks) — cùng kiểu chip bấm-để-bật/tắt đã dùng cho "Gộp nhân vật/camera". */}
      {selectedPathId &&
        (() => {
          const path = pathList.find((p) => p.id === selectedPathId);
          const candidates = [
            ...characters.map((c) => ({ id: c.url, name: c.name })),
            ...cameraList.map((c) => ({ id: c.id, name: c.name })),
          ].filter((c) => c.id !== path?.targetUrl);
          return (
            <section className="mb-5">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Thêm người đi cùng path</h3>
              <p className="mb-1.5 text-[11px] text-zinc-500">Chọn thêm nhân vật/camera khác cũng đi dọc path này (ngoài đích chính).</p>
              {candidates.length === 0 ? (
                <p className="text-xs text-zinc-600">Cần thêm ít nhất 1 nhân vật/camera khác trong cảnh.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {candidates.map((c) => {
                    const active = !!path?.secondaryTargetUrls.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() =>
                          active
                            ? stageRef.current?.removePathSecondaryTarget(selectedPathId, c.id)
                            : stageRef.current?.addPathSecondaryTarget(selectedPathId, c.id)
                        }
                        className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                          active ? "bg-fuchsia-500 text-white" : "border border-zinc-600 text-zinc-300 hover:border-fuchsia-500"
                        }`}
                      >
                        {active ? "✓ " : ""}
                        {c.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })()}

      {/* SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Transform" kiểu topview.ai — "làm thông số
          của path") — Position = centroid hiện tại (gõ số = dời cả path theo delta); Rotation/Scale = lũy
          kế quanh centroid kể từ lúc path được vẽ (xem pathTransformRef/setPathTransform bên
          LocationPositionStage3D.tsx) — cùng pattern Transform của nhân vật/camera, không có khoá tỉ lệ
          Scale (3 trục độc lập, giống camera, path không có lý do bắt buộc giữ tỉ lệ vuông). */}
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Transform</h3>

        <div className="mb-3">
          <p className="mb-1 text-[11px] text-zinc-500">Position</p>
          <div className="grid grid-cols-3 gap-1.5">
            <TransformNumberField axis="X" value={pathTransform?.positionX ?? 0} onCommit={setPathPositionX} step={0.1} />
            <TransformNumberField axis="Y" value={pathTransform?.positionY ?? 0} onCommit={setPathPositionY} step={0.1} />
            <TransformNumberField axis="Z" value={pathTransform?.positionZ ?? 0} onCommit={setPathPositionZ} step={0.1} />
          </div>
        </div>

        <div className="mb-3">
          <p className="mb-1 text-[11px] text-zinc-500">Rotation</p>
          <div className="grid grid-cols-3 gap-1.5">
            <TransformNumberField axis="X" value={((pathTransform?.rotationX ?? 0) * 180) / Math.PI} onCommit={setPathRotationXDeg} step={1} />
            <TransformNumberField axis="Y" value={((pathTransform?.rotationY ?? 0) * 180) / Math.PI} onCommit={setPathRotationYDeg} step={1} />
            <TransformNumberField axis="Z" value={((pathTransform?.rotationZ ?? 0) * 180) / Math.PI} onCommit={setPathRotationZDeg} step={1} />
          </div>
        </div>

        <div>
          <p className="mb-1 text-[11px] text-zinc-500">Scale</p>
          <div className="grid grid-cols-3 gap-1.5">
            <TransformNumberField axis="X" value={pathTransform?.scaleX ?? 1} onCommit={setPathScaleX} step={0.05} />
            <TransformNumberField axis="Y" value={pathTransform?.scaleY ?? 1} onCommit={setPathScaleY} step={0.05} />
            <TransformNumberField axis="Z" value={pathTransform?.scaleZ ?? 1} onCommit={setPathScaleZ} step={0.05} />
          </div>
        </div>
      </section>
    </>
  ) : null;

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel camera đầy đủ kiểu TopView/Spline: dropdown chọn camera,
  // đổi tên, Transform Position/Rotation nhập số, Lens Focal length/Aspect ratio, nút "Control camera",
  // Look-at) — panel THAY THẾ rightPanelBody/characterPanelBody khi đang chọn 1 CAMERA (ưu tiên cao nhất
  // trong 3 panel — xem chỗ render `cameraPanelBody ?? characterPanelBody ?? rightPanelBody` bên dưới).
  const ASPECT_PRESETS: { label: string; value: number }[] = [
    { label: "16:9", value: 16 / 9 },
    { label: "9:16", value: 9 / 16 },
    { label: "1:1", value: 1 },
    { label: "4:3", value: 4 / 3 },
  ];
  const cameraPanelBody = selectedCameraInfo ? (
    <>
      {/* Khối "Camera preview" (header/badge/nút Enter-Exit/ô preview) giờ nằm ở cameraPreviewSection,
          render CỐ ĐỊNH 1 lần bên ngoài panel này — xem lý do đầy đủ (khử rò rỉ WebGL context) ở khai báo
          cameraPreviewBox/cameraPreviewSection phía trên. Panel này chỉ còn dropdown chọn camera + rename +
          Transform/Lens/Look-at. */}
      <select
        value={selectedCameraId ?? ""}
        onChange={(e) => stageRef.current?.selectCameraById(e.target.value)}
        className="mb-3 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
      >
        {cameraList.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>

      <div className="mb-4 flex items-center justify-between gap-2">
        {renamingCamera ? (
          <input
            autoFocus
            value={cameraRenameDraft}
            onChange={(e) => setCameraRenameDraft(e.target.value)}
            onBlur={commitRenameCamera}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRenameCamera();
              if (e.key === "Escape") setRenamingCamera(false);
            }}
            className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100 focus:border-fuchsia-500 focus:outline-none"
          />
        ) : (
          <span className="truncate text-sm font-semibold text-zinc-100">{selectedCameraInfo.name}</span>
        )}
        {!renamingCamera && (
          <button type="button" onClick={startRenameCamera} className="shrink-0 text-zinc-400 hover:text-zinc-100" title="Đổi tên">
            ✎
          </button>
        )}
      </div>

      {/* SỬA (phản hồi thật user: "gộp nhân vật" giờ cho gộp CẢ camera — hỏi "hiện tại mình chỉ cho gộp
          nhân vật với nhân vật đúng không", xác nhận muốn mở rộng) — panel camera giờ có khối "Gộp" y hệt
          panel nhân vật (xem khối tương ứng ở characterPanelBody), cho chọn thêm nhân vật/camera khác để
          di chuyển/xoay cùng nhau như 1 khối — cùng hàm toggleGroupMember/leaveGroup tổng quát, cùng
          groupId namespace. */}
      {selectedCameraTransform &&
        (() => {
          const myGroupId = selectedCameraInfo.groupId ?? undefined;
          const camMates = myGroupId
            ? [
                ...characters.filter((c) => c.groupId === myGroupId).map((c) => ({ id: c.url, name: c.name })),
                ...cameraList.filter((c) => c.groupId === myGroupId && c.id !== selectedCameraInfo.id).map((c) => ({ id: c.id, name: c.name })),
              ]
            : [];
          return (
            <>
              {camMates.length > 0 && (
                <div className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-2">
                  <p className="text-xs text-zinc-300">
                    Đang gộp với: <span className="font-medium text-zinc-100">{camMates.map((c) => c.name).join(", ")}</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => leaveGroup(selectedCameraInfo.id)}
                    className="shrink-0 text-xs text-zinc-500 hover:text-red-400"
                  >
                    Tách nhóm
                  </button>
                </div>
              )}
              <div className="mb-4">
                <p className="mb-1.5 text-[11px] text-zinc-500">
                  Gộp nhân vật/camera — chọn thêm để di chuyển/xoay cùng nhau như 1 khối.
                </p>
                {characters.length === 0 && cameraList.filter((c) => c.id !== selectedCameraInfo.id).length === 0 ? (
                  <p className="text-xs text-zinc-600">Cần thêm ít nhất 1 nhân vật/camera khác trong cảnh.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      ...characters.map((c) => ({ id: c.url, name: c.name, groupId: c.groupId })),
                      ...cameraList.filter((c) => c.id !== selectedCameraInfo.id).map((c) => ({ id: c.id, name: c.name, groupId: c.groupId ?? undefined })),
                    ].map((c) => {
                      const inSameGroup = !!myGroupId && c.groupId === myGroupId;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => toggleGroupMember(selectedCameraInfo.id, c.id)}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                            inSameGroup ? "bg-fuchsia-500 text-white" : "border border-zinc-600 text-zinc-300 hover:border-fuchsia-500"
                          }`}
                        >
                          {inSameGroup ? "✓ " : ""}
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          );
        })()}

      <section className="mb-4">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Transform</h3>
        <p className="mb-1.5 text-[10px] text-zinc-500">Position</p>
        <div className="mb-2 grid grid-cols-3 gap-1.5">
          <TransformNumberField axis="X" value={selectedCameraTransform?.worldX ?? 0} onCommit={setCameraPositionX} step={0.1} />
          <TransformNumberField axis="Y" value={selectedCameraTransform?.worldY ?? 0} onCommit={setCameraPositionY} step={0.1} />
          <TransformNumberField axis="Z" value={selectedCameraTransform?.worldZ ?? 0} onCommit={setCameraPositionZ} step={0.1} />
        </div>
        <p className="mb-1.5 text-[10px] text-zinc-500">
          Rotation{lookAtEnabled && <span className="ml-1 text-zinc-600">(đang khoá theo Look-at)</span>}
        </p>
        <div className="grid grid-cols-3 gap-1.5">
          <TransformNumberField
            axis="X"
            value={selectedCameraTransform?.rotationXDeg ?? 0}
            onCommit={setCameraRotationXDeg}
            step={1}
          />
          <TransformNumberField
            axis="Y"
            value={selectedCameraTransform?.rotationYDeg ?? 0}
            onCommit={setCameraRotationYDeg}
            step={1}
          />
          <TransformNumberField
            axis="Z"
            value={selectedCameraTransform?.rotationZDeg ?? 0}
            onCommit={setCameraRotationZDeg}
            step={1}
          />
        </div>
      </section>

      {/* SỬA (phản hồi thật user, "Facing: Path/Original") — xem ghi chú đầy đủ ở khối tương tự bên panel
          nhân vật phía trên (KHÔNG kèm điều kiện pathSelected, cùng lý do). */}
      {pathTargetUrl === selectedCameraId && (
        <section className="mb-4 flex items-center justify-between">
          <p className="text-[11px] text-zinc-500">Facing</p>
          <div className="flex items-center gap-1.5">
            <div className="flex overflow-hidden rounded-lg border border-zinc-700">
              {(["path", "original"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => selectedCameraId && setCameraPathFacing(selectedCameraId, f)}
                  className={`px-3 py-1 text-xs capitalize ${
                    (selectedCameraTransform?.pathFacing ?? "path") === f
                      ? "bg-fuchsia-500 text-white"
                      : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {f === "path" ? "Path" : "Original"}
                </button>
              ))}
            </div>
            {/* SỬA (phản hồi thật user: "gắn cố định lên path, 1 nút bên cạnh nút Path mới kéo ra được") —
                xem ghi chú đầy đủ ở khối tương tự bên panel nhân vật phía trên. */}
            <button
              type="button"
              onClick={() => selectedCameraId && setCameraPathLocked(selectedCameraId, !(selectedCameraTransform?.pathLocked ?? true))}
              title={(selectedCameraTransform?.pathLocked ?? true) ? "Đang khoá vào path — bấm để mở khoá, kéo tự do" : "Đang mở khoá — bấm để khoá lại vào path"}
              className="rounded-lg border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:border-fuchsia-500"
            >
              {(selectedCameraTransform?.pathLocked ?? true) ? "🔒" : "🔓"}
            </button>
          </div>
        </section>
      )}

      <section className="mb-4">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Lens</h3>
        <div className="mb-3">
          <div className="mb-1 flex items-center justify-between text-xs text-zinc-300">
            <span>Focal length</span>
            <span className="text-zinc-500">{(selectedCameraTransform?.focalLengthMm ?? 35).toFixed(0)} mm</span>
          </div>
          <input
            type="range"
            min={14}
            max={135}
            step={1}
            value={selectedCameraTransform?.focalLengthMm ?? 35}
            onChange={(e) => setCameraFocalLength(parseFloat(e.target.value))}
            className="w-full accent-fuchsia-500"
          />
        </div>
        <div>
          <p className="mb-1.5 text-xs text-zinc-300">Aspect ratio</p>
          <select
            value={selectedCameraTransform?.aspect ?? 16 / 9}
            onChange={(e) => setCameraAspect(parseFloat(e.target.value))}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
          >
            {ASPECT_PRESETS.map((a) => (
              <option key={a.label} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section>
        <h3 className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-zinc-500">
          <span>Look-at</span>
          <input
            type="checkbox"
            checked={lookAtEnabled}
            onChange={(e) => toggleLookAt(e.target.checked)}
            className="h-4 w-4 accent-fuchsia-500"
          />
        </h3>
        {lookAtEnabled && (
          <>
            {/* SỬA (phản hồi thật user, gửi video mẫu topview.ai: panel "Look-at" có "Select target"/
                "Select from viewport" — thay vì CHỈ gõ tay X/Y/Z) — cùng tinh thần "Apply to" của Path:
                "" = Free point (gõ tay X/Y/Z tự do bên dưới như trước); chọn 1 nhân vật/camera = nhắm
                NGAY vào vị trí hiện tại của vật đó (X/Y/Z bên dưới tự điền theo, vẫn sửa tay được tiếp
                nếu muốn tinh chỉnh thêm — không khoá cứng field). */}
            <p className="mb-1 text-[11px] text-zinc-500">Select target</p>
            <select
              value={selectedCameraTransform?.lookAtTargetUrl ?? ""}
              onChange={(e) => setCameraLookAtTargetUrl(e.target.value || null)}
              className="mb-2 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
            >
              <option value="">Free point</option>
              {characters.length > 0 && (
                <optgroup label="Nhân vật">
                  {characters.map((c) => (
                    <option key={c.url} value={c.url}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {cameraList.length > 0 && (
                <optgroup label="Camera">
                  {cameraList
                    .filter((c) => c.id !== selectedCameraId)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
            <button
              type="button"
              onClick={() => selectedCameraId && stageRef.current?.enterCameraLookAtTargetPickMode(selectedCameraId)}
              className="mb-2 w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500"
            >
              Select from viewport
            </button>
            <div className="grid grid-cols-3 gap-1.5">
              <TransformNumberField
                axis="X"
                value={selectedCameraTransform?.lookAtX ?? 0}
                onCommit={(v) => setCameraLookAtAxis("x", v)}
                step={0.1}
              />
              <TransformNumberField
                axis="Y"
                value={selectedCameraTransform?.lookAtY ?? 0}
                onCommit={(v) => setCameraLookAtAxis("y", v)}
                step={0.1}
              />
              <TransformNumberField
                axis="Z"
                value={selectedCameraTransform?.lookAtZ ?? 0}
                onCommit={(v) => setCameraLookAtAxis("z", v)}
                step={0.1}
              />
            </div>
          </>
        )}
      </section>
    </>
  ) : null;

  return (
    <div className="relative h-screen bg-black text-zinc-100">
      {/* Thanh trên cùng — SỬA (phản hồi thật user, khoanh đỏ dải đen trên cùng: "có 1 khoảng đen trên mà
          anh vẽ đó hãy bỏ đi và dành cho không gian 3d") — bỏ hẳn thanh nền đen chiếm 1 dòng riêng (h-12
          trước đây đẩy khung 3D xuống thấp hơn); giờ header là 1 lớp NỔI (absolute, nền trong suốt) đè lên
          góc trên khung 3D, khung 3D bên dưới kéo dài lên hết từ y=0. Giữ nguyên "pointer-events-none ở
          lớp ngoài + pointer-events-auto ở từng nút" — đúng bug đã gặp trước đây với khối prompt (click
          thật bị khối trong suốt nuốt mất) — mỗi cụm nút tự có nền pill riêng (bg-black/40 backdrop-blur)
          để không bị chìm khi khung 3D sáng màu/có ảnh bối cảnh sáng. */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex h-12 items-center gap-3 px-4">
        <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-black/40 px-3 py-1.5 backdrop-blur">
          <Link href="/video-tu-y-tuong" className="text-zinc-300 hover:text-white" title="Quay lại">
            ←
          </Link>
          <span className="text-sm font-semibold">3D Builder</span>
          <span className="hidden text-xs text-zinc-400 sm:inline">· Untitled</span>
        </div>
        <div className="flex-1" />
        <button
          type="button"
          onClick={handleOpenExportModal}
          disabled={!backgroundUrl && characters.length === 0}
          className="pointer-events-auto rounded-lg border-2 border-fuchsia-500 bg-fuchsia-500/20 px-4 py-1.5 text-sm font-semibold text-white backdrop-blur hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-40"
        >
          ⬇ Export
        </button>
      </header>

      <div className="flex h-full min-h-0">
        {/* Cột trái — icon rail + panel theo tab. ẨN HẲN dưới md (768px, xem ghi chú mobileDrawer phía
            trên) — trên di động dùng thanh tab ngang + ngăn kéo toàn màn hình ở cuối file thay thế. */}
        <div className="relative hidden shrink-0 border-r border-zinc-800 md:flex">
          {/* SỬA (header giờ nổi đè lên khung 3D, không còn chiếm dòng riêng) — chừa pt-14 ở đầu dải icon
              lẫn panel bên dưới để nội dung không bị nút "← 3D Builder" của header đè lên. */}
          <nav className="flex w-20 flex-col items-center gap-1 border-r border-zinc-800 pb-3 pt-14">
            {LEFT_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  // SỬA (phản hồi thật user: "nhấn vào nút camera hay character khi mũi tên bị ẩn vào thì
                  // không hiện ra, phải nhấn mũi tên mới hiện" — trước đây nút tab chỉ đổi activeTab, không
                  // đụng tới leftPanelCollapsed, nên nếu panel đang thu gọn (bấm mũi tên "‹"/"›" lúc trước),
                  // bấm lại nút Camera/Character chỉ đổi tab NGẦM bên trong mà panel vẫn ẩn, nhìn như
                  // "không có tác dụng" — giờ bấm nút tab cũng LUÔN mở lại panel nếu đang thu gọn.
                  setActiveTab(tab.key);
                  setLeftPanelCollapsed(false);
                }}
                className={`flex w-16 flex-col items-center gap-1 rounded-lg py-2 text-[11px] ${
                  activeTab === tab.key ? "bg-zinc-800 text-fuchsia-400" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                }`}
              >
                <span className="text-lg leading-none">{tab.icon}</span>
                {tab.label}
              </button>
            ))}
          </nav>

          {/* Nút thu gọn/mở rộng panel bên phải dải icon — nổi giữa cạnh phải panel */}
          <button
            type="button"
            onClick={() => setLeftPanelCollapsed((v) => !v)}
            title={leftPanelCollapsed ? "Mở rộng" : "Thu gọn"}
            className="absolute top-1/2 z-10 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-zinc-400 shadow hover:border-fuchsia-500 hover:text-fuchsia-400"
            style={{ left: leftPanelCollapsed ? "4.5rem" : "22.5rem" }}
          >
            {leftPanelCollapsed ? "›" : "‹"}
          </button>

          <div className={`overflow-y-auto px-4 pb-4 pt-14 ${leftPanelCollapsed ? "hidden w-0 p-0" : "w-72"}`}>{leftPanelBody}</div>
        </div>

        {/* Khung 3D ở giữa — SỬA (phản hồi thật user: "chưa cho nhân vật vào 3D được" — trước đây khung
            3D CHỈ hiện sau khi đã upload ảnh bối cảnh, nên bấm thêm nhân vật trước đó không thấy gì cả,
            vẫn kẹt ở màn hình "Bấm để chọn ảnh") — luôn dựng khung 3D (sàn phẳng mặc định), cho thêm
            nhân vật được ngay cả khi chưa có ảnh; ô upload ảnh chuyển thành gợi ý nổi phía trên, không
            còn chặn hẳn khung 3D nữa. */}
        <div className="relative flex min-w-0 flex-1 items-center justify-center bg-zinc-950">
          <LocationPositionStage3D
            ref={stageRef}
            locationUrl={backgroundUrl ?? ""}
            characters={characters}
            testPoints={NO_TEST_POINTS}
            depthImageUrl={depthImageUrl}
            groundMaskUrl={groundMaskUrl}
            horizonY={horizonY}
            lightSettings={previewLightSettings ?? lightSettings}
            characterHeightUnits={1.0}
            onCharacterMove={handleCharacterMove}
            onCharacterWorldXZ={handleCharacterWorldXZ}
            onCharacterRotate={handleCharacterRotate}
            onCharacterRotateX={handleCharacterRotateX}
            onCharacterRotateZ={handleCharacterRotateZ}
            onCharacterElevate={handleCharacterElevate}
            onCharacterScale={handleCharacterScale}
            onCharacterPathFacing={handleCharacterPathFacing}
            onCharacterPreFacingRotation={handleCharacterPreFacingRotation}
            onCharacterPathLocked={handleCharacterPathLocked}
            onCharacterSelect={handleCharacterSelect}
            onCharacterDeleteRequest={removeCharacter}
            onCharacterTransform={handleCharacterTransform}
            cameraPreviewMountEl={cameraPreviewEl}
            onCamerasChanged={(count) => setCameraActive(count > 0)}
            onCamerasListChanged={handleCamerasListChanged}
            onCameraSelect={handleCameraSelect}
            onCameraTransform={handleCameraTransform}
            onCameraViewActiveChanged={handleCameraViewActiveChanged}
            motionPanelLabel={activeMotion ? MOTION_LABELS[activeMotion] ?? activeMotion : ""}
            motionPanelParams={activeMotion ? motionParamsValue : null}
            motionPanelMirrorAvailable={mirrorAvailable}
            onMotionPanelChange={applyMotion}
            onMotionPanelStop={handleMotionPanelStop}
            onPathSelect={setSelectedPathId}
            onPathTargetChange={setPathTargetUrl}
            onPathTransformChange={setPathTransform}
            onPathListChange={setPathList}
            onCustomPoseListChange={setCustomPoseNames}
            onPoseEditChange={handlePoseEditChange}
          />
          {/* SỬA (phản hồi thật user, gửi ảnh chụp: "bỏ dòng này đi" — bỏ hẳn nút nổi "Bấm để chọn ảnh
              bối cảnh" giữa khung 3D — panel BÊN PHẢI (mục "Background", xem rightPanelBody) đã có sẵn
              đúng chức năng này ("Chưa có ảnh bối cảnh — bấm để thêm"), không mất tính năng gì cả. */}
          {buildingBlockout && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-sm text-zinc-300">
              Đang dựng khối 3D từ ảnh bối cảnh...
            </div>
          )}
          {bgError && (
            <div className="absolute bottom-20 left-1/2 -translate-x-1/2 rounded-lg border border-red-900/60 bg-red-950/80 px-3 py-1.5 text-xs text-red-300">
              {bgError}
            </div>
          )}

          {/* SỬA (phản hồi thật user, gửi ảnh mẫu "Video từ ý tưởng": "khi mở tab 3D Builder thì có các
              nút này để chuyển tab và viết prompt" — thanh prompt mirror bố cục bên đó (toolbar + ô
              prompt + khối toggle hình-ảnh/video/3D Builder + nút Tạo). SỬA tiếp (phản hồi thật user:
              "vẫn còn khối đen ngoài", xác nhận qua AskUserQuestion đây là dải đen tràn HẾT CHIỀU RỘNG
              MÀN HÌNH vì bản trước đặt khối này làm 1 row RIÊNG, sibling SAU cả cột trái/phải) — giờ ghim
              absolute NGAY TRONG cột giữa này (như "Bấm để chọn ảnh bối cảnh" cũ từng làm), width tự giới
              hạn đúng bằng khung 3D, không còn lan ra ngoài dải icon trái/panel phải nữa. "hình ảnh"/
              "video" điều hướng ngược sang /video-tu-y-tuong?tab=...; "3D Builder" là tab đang mở nên để
              tĩnh. Logic prompt dùng lại nguyên scenePromptText/handleScenePromptSubmit. ẨN trên di động
              (hidden md:flex). */}
          {/* SỬA (phản hồi thật user, khoanh đỏ góc dưới-trái khung 3D: "2 chức năng này bị mất" — mất
              đúng 2 nút "Vẽ path"/"Phóng to toàn màn hình" sẵn có của LocationPositionStage3D, vốn đặt
              `absolute bottom-1.5 left-1.5` trong CÙNG 1 khung 3D (cùng vị trí tương đối với khối prompt
              mới thêm) — px-3 đều 2 bên quá hẹp, khi panel trái/phải đang thu gọn (cột giữa rộng ra hết
              cỡ) khối prompt (w-full, max-w-4xl chỉ LÀ GIỚI HẠN TRẦN, không tự nới hẹp lại) tràn gần sát
              mép trái cột, đè đúng lên góc có 2 nút đó. Đổi "px-3" thành "pl-16 pr-3" — chừa hẳn khoảng
              trống bên trái đủ rộng (~64px, hơn cụm icon ~46px 1 khoảng an toàn) cho 2 cụm nút move/rotate
              (bottom-[90px]) và path/fullscreen (bottom-1.5) của khung 3D, không còn bị khối prompt che.
              SỬA tiếp (phản hồi thật user, gửi video quay màn hình: bấm thật bằng chuột vào nút "Xoay"/
              "Vẽ path"/"Phóng to toàn màn hình" không phản ứng gì — lỗi thật phát hiện: pl-16/pr-3 chỉ đẩy
              NỘI DUNG (khối bo viền) vào giữa bằng flex+justify-center, nhưng chính CÁI DIV NGOÀI này vẫn
              trải "inset-x-0" HẾT BỀ RỘNG cột 3D kể cả phần đệm trống 2 bên — div trong suốt (không có
              nền) nên MẮT không thấy, nhưng vẫn là 1 lớp chặn chuột thật (z-10, pointer-events mặc định
              auto) nằm ĐÈ LÊN đúng vùng 2 cụm nút đó, nuốt mất sự kiện click dù mắt nhìn thấy nút bình
              thường. Test bằng click giả lập qua ref trước đó "qua" được vì click synthetic đó gọi thẳng
              vào element, không đi qua hit-test thật của trình duyệt như chuột thật — nên không lộ ra lỗi
              này. Fix đúng gốc: tắt pointer-events trên lớp NGOÀI (pointer-events-none), bật lại
              pointer-events-auto CHỈ trên khối bo viền thật bên trong — vùng đệm trống 2 bên giờ "trong
              suốt" cả với chuột, click xuyên qua thẳng xuống đúng 2 cụm nút bên dưới. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 hidden justify-center pl-16 pr-3 md:flex">
            {/* SỬA (phản hồi thật user: "cho khối này dài ra thêm" — max-w-2xl lúc mới dời vào cột giữa
                hẹp hơn hẳn bề rộng thật của cột (đã trừ hao quá tay) — nới lên max-w-4xl, vẫn chừa lề 2
                bên (px-3 ở div cha) để không chạm sát viền khung 3D.
                SỬA tiếp (phản hồi thật user, khoanh đỏ 2 bên + mũi tên trên/dưới khung timeline: "cho dài
                thêm như hình màu đỏ") — khi timeline đang mở, nới rộng hẳn ra max-w-6xl (gần hết bề ngang
                cột giữa) VÀ cho các hàng track cao hơn (padding theo chiều dọc) để khung timeline có nhiều
                không gian hơn, không chỉ co cụm ở giữa như khi đang gõ prompt thường.
                SỬA tiếp (phản hồi thật user, khoanh đỏ 2 bên: "tăng chiều dài") — bỏ hẳn giới hạn max-w khi
                timeline đang mở (max-w-none), tràn hết bề ngang cột giữa (chỉ còn pl-16/pr-3 của div cha
                chừa lề). */}
            <div
              className={`pointer-events-auto relative flex w-full flex-col gap-2 rounded-2xl border border-zinc-500 bg-black p-3 ${
                timelineOpen ? "max-w-none" : "max-w-4xl"
              }`}
            >
              {/* SỬA (phản hồi thật user, khoanh đỏ 2 mũi tên trên/dưới: "nhấn mũi tên bên dưới cho khối
                  viết prompt trôi xuống... muốn hiện hết như hiện tại thì nhấn mũi tên phần trên") — 2 nút
                  mũi tên cố định ở GIỮA viền trên/dưới của khối, đè nhẹ ra ngoài (-top-3/-bottom-3) giống
                  kiểu "tay cầm" thu gọn panel trái đã có (nút ‹/› cạnh panel Characters). Mũi tên DƯỚI
                  luôn thu gọn (setPromptBarCollapsed(true)), mũi tên TRÊN luôn mở lại đầy đủ (false) —
                  không phải 1 nút toggle duy nhất, đúng 2 hành vi cố định như user mô tả. */}
              <button
                type="button"
                onClick={() => setPromptBarCollapsed(false)}
                title="Hiện đầy đủ"
                className="absolute -top-3 left-1/2 z-20 flex h-6 w-10 -translate-x-1/2 items-center justify-center rounded-full border border-zinc-600 bg-zinc-900 text-xs text-zinc-300 hover:border-fuchsia-500 hover:text-fuchsia-400"
              >
                ▲
              </button>
              <button
                type="button"
                onClick={() => setPromptBarCollapsed(true)}
                title="Thu gọn"
                className="absolute -bottom-3 left-1/2 z-20 flex h-6 w-10 -translate-x-1/2 items-center justify-center rounded-full border border-zinc-600 bg-zinc-900 text-xs text-zinc-300 hover:border-fuchsia-500 hover:text-fuchsia-400"
              >
                ▼
              </button>

              <div className="flex items-start gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  {/* SỬA (phản hồi thật user, khoanh đỏ cả khối: "ẩn toàn bộ các khối này đi" — trước đó
                      bấm Play chỉ ẩn mỗi ô viết prompt, hàng chip (character/camera/màu sắc/+/model/1080/
                      16:9) + cột toggle hình-ảnh/video/Tạo bên phải vẫn còn hiện — giờ ẩn SẠCH toàn bộ,
                      chỉ còn đúng khung timeline. Nút thoát lại prompt nằm NGAY trong khung timeline (xem
                      "✕" cạnh "Scene" bên dưới), vì hàng chip chứa nút Play bị ẩn mất không còn bấm lại
                      được từ đó nữa. */}
                  {!timelineOpen && (
                  <div className="flex flex-wrap items-center gap-3">
                    {/* SỬA (phản hồi thật user, gửi ảnh mẫu icon ảnh: "xóa nút character và thay bằng biểu
                        tượng ảnh bối cảnh này... hiện chữ Scene và làm tính năng này" — chip "character"
                        trước đây CHỈ LÀ TĨNH (chưa có modal tham chiếu, để dành cho sau) — đổi hẳn thành
                        nút CÓ chức năng thật: icon ảnh + tooltip "Scene", bấm mở file picker upload ảnh
                        bối cảnh, dùng lại NGUYÊN handleBackgroundFile đã có (cùng hàm panel "Background"
                        bên phải đang dùng) — không viết thêm luồng upload mới, tránh 2 nơi lưu lệch nhau.
                        Viền tô fuchsia khi ĐÃ có ảnh bối cảnh (backgroundUrl), giống quy ước nút "Đính kèm
                        ảnh" bên cạnh. */}
                    {/* SỬA (phản hồi thật user: "nút + và nút Scene cùng 1 công dụng rồi" — xác nhận đúng,
                        gộp hẳn 2 nút ảnh (Scene + "+" đính kèm tham chiếu) làm 1 — lý do: handleScenePromptSubmit
                        vốn đã tự lấy chính ảnh "+" làm luôn ảnh bối cảnh khi bấm "Tạo" (qua
                        uploadAndBlockoutBackground), nên giữ 2 nút riêng là thừa, dễ gây hiểu lầm "2 ảnh khác
                        nhau". Giờ chỉ còn 1 nút: chọn ảnh là HIỂN THỊ NGAY làm nền (gọi thẳng
                        handleBackgroundFile, giống nút Scene cũ, xem trực quan ngay không cần chờ) — ĐỒNG THỜI
                        lưu vào scenePromptImageFile để nếu sau đó viết prompt + bấm "Tạo" thì AI dùng chính ảnh
                        này dàn cảnh (giữ nguyên nhánh if trong handleScenePromptSubmit, không cần sửa). Không
                        viết prompt/không bấm Tạo thì ảnh vẫn ở lại làm nền bình thường — không mất chức năng
                        nào so với 2 nút cũ. */}
                    <label
                      className={`flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-zinc-700 hover:bg-zinc-600 ${
                        backgroundUrl ? "ring-2 ring-fuchsia-500" : ""
                      }`}
                      title={scenePromptImageFile ? scenePromptImageFile.name : "Đính kèm ảnh — vừa làm nền, vừa dùng cho AI dàn cảnh nếu viết prompt"}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="text-zinc-200">
                        <rect x="3" y="4" width="18" height="16" rx="2" />
                        <circle cx="8.5" cy="9.5" r="1.5" fill="currentColor" stroke="none" />
                        <path d="M3 16l5-5 4 4 3-3 6 6" />
                      </svg>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          handleBackgroundFile(file);
                          setScenePromptImageFile(file);
                          setScenePromptError(null);
                        }}
                      />
                    </label>
                    {/* THÊM (phản hồi thật user: "đưa 1 đoạn video vào để AI tham khảo tạo đường đi của
                        camera giống trong video" — xác nhận "có") — nút riêng, KHÔNG làm nền (khác hẳn nút
                        ảnh bên trái) — chỉ để AI tham khảo kiểu chuyển động camera, xem extractVideoFrames +
                        handleScenePromptSubmit. */}
                    <label
                      className={`flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-zinc-700 hover:bg-zinc-600 ${
                        cameraRefVideoFile ? "ring-2 ring-fuchsia-500" : ""
                      }`}
                      title={cameraRefVideoFile ? `Video tham khảo camera: ${cameraRefVideoFile.name}` : "Đính kèm video — AI tham khảo kiểu chuyển động camera trong video này"}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="text-zinc-200">
                        <rect x="2" y="5" width="15" height="14" rx="2" />
                        <path d="M17 9l5-3v12l-5-3" />
                      </svg>
                      <input
                        type="file"
                        accept="video/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          setCameraRefVideoFile(file);
                          setScenePromptError(null);
                        }}
                      />
                    </label>
                    {/* SỬA (phản hồi thật user, gửi ảnh mẫu icon tam giác play: "thay nút camera bằng nút
                        này, chỏ chuột vào hiển thị Play animation") — thay hẳn chip "camera" (icon máy
                        ảnh, tĩnh "để dành cho sau") bằng icon tam giác play.
                        SỬA tiếp (phản hồi thật user, gửi ảnh mẫu khung timeline topview.ai: "nhấn vào play
                        thì ẩn ô viết prompt đi và hiện lên ô đã khoanh") — giờ CÓ chức năng thật: bấm toggle
                        hiện/ẩn khung timeline (xem timelineOpen, thay chỗ ô viết prompt bên dưới).
                        SỬA tiếp (phản hồi thật user: "thiết kế biểu tượng timeline") — icon tam giác play
                        đơn thuần dễ gây hiểu lầm là nút Phát (đã có nút Phát/Dừng RIÊNG ngay trong khung
                        timeline) — đổi hẳn sang 1 icon mini-timeline: 1 đường track ngang + 2 chấm thoi
                        keyframe + 1 vạch playhead đứng, mô phỏng đúng bố cục ruler/keyframe/playhead của
                        khung timeline thật bên dưới, nhận diện rõ ràng hơn là nút MỞ timeline. */}
                    <button
                      type="button"
                      onClick={() => setTimelineOpen((v) => !v)}
                      title="Timeline"
                      className={`flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base ${
                        timelineOpen ? "bg-fuchsia-600 text-white" : "text-zinc-400 hover:bg-zinc-700"
                      }`}
                    >
                      {/* SỬA (phản hồi thật user: "cho biểu tượng này to lên nhỏ quá", rồi "to thêm") —
                          tăng kích thước icon h-4 w-4 → h-5 w-5 → h-6 w-6, dễ nhận ra hơn trong hàng chip. */}
                      <svg viewBox="0 0 24 24" fill="none" className="h-6 w-6 shrink-0">
                        <line x1="3" y1="12" x2="21" y2="12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                        <rect
                          x="7"
                          y="10"
                          width="2.6"
                          height="2.6"
                          rx="0.4"
                          transform="rotate(45 8.3 11.3)"
                          fill={timelineOpen ? "currentColor" : "#22d3ee"}
                        />
                        <rect
                          x="14.1"
                          y="10"
                          width="2.6"
                          height="2.6"
                          rx="0.4"
                          transform="rotate(45 15.4 11.3)"
                          fill={timelineOpen ? "currentColor" : "#22d3ee"}
                        />
                        <line
                          x1="12"
                          y1="5"
                          x2="12"
                          y2="19"
                          stroke={timelineOpen ? "currentColor" : "#22d3ee"}
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                    {/* SỬA (phản hồi thật user: "tạo lại nút play animation bên cạnh timeline" — icon tam
                        giác play cũ đã bị thay hẳn bằng icon mini-timeline ở nút phía trên, giờ tách ra
                        làm 1 nút RIÊNG ngay cạnh, dùng chung state/logic handleToggleTimelinePlayback với
                        nút ▶/⏸ trong khung timeline nên 2 nút luôn đồng bộ trạng thái). */}
                    <button
                      type="button"
                      onClick={handleToggleTimelinePlayback}
                      title="Play animation"
                      className={`flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base ${
                        timelinePlaying ? "bg-fuchsia-600 text-white" : "text-zinc-400 hover:bg-zinc-700"
                      }`}
                    >
                      <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0">
                        {timelinePlaying ? (
                          <path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor" />
                        ) : (
                          <path d="M7 4l13 8-13 8z" fill="#22d3ee" />
                        )}
                      </svg>
                    </button>
                    {/* SỬA (phản hồi thật user, ảnh khoanh đỏ chip "màu sắc": "xóa màu sắc đi thay vào đó
                        nút ánh sáng" — chip "màu sắc" trước đây CHỈ LÀ TĨNH (title "Chưa có — để dành cho
                        sau", không bấm được) — đổi hẳn thành nút CÓ chức năng thật: mở ĐÚNG modal "Global
                        lighting" đã có sẵn ở panel phải (xem section Global lighting, setLightModalOpen),
                        không viết thêm luồng chỉnh sáng mới — chỉ thêm 1 lối tắt mở nhanh từ thanh prompt,
                        đỡ phải cuộn sang panel phải mỗi lần muốn chỉnh đèn. */}
                    <button
                      type="button"
                      onClick={() => setLightModalOpen(true)}
                      title={lightSettings && lightSettings.length > 0 ? `${lightSettings.length} nguồn sáng đã chỉnh` : "Ánh sáng — mặc định, bấm để chỉnh"}
                      className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-300 hover:bg-zinc-800"
                    >
                      <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0">
                        <circle cx="12" cy="12" r="5" fill="none" stroke="#fbbf24" strokeWidth="1.5" />
                        <path
                          d="M12 1v3M12 20v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"
                          stroke="#fbbf24"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                      </svg>
                      ánh sáng
                    </button>

                    <div className="flex items-center gap-2 rounded-full border border-zinc-600 p-1">
                      <select
                        value={scenePromptModel}
                        onChange={(e) => setScenePromptModel(e.target.value)}
                        title="Chọn model AI"
                        className="h-6 rounded-full bg-zinc-700 px-3 text-xs text-zinc-200 outline-none"
                      >
                        {SCENE_PROMPT_MODELS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <span className="flex h-6 items-center rounded-full bg-zinc-700 px-3 text-xs text-zinc-400" title="Chưa có — để dành cho sau">
                        1080
                      </span>
                      <span className="flex h-6 items-center rounded-full bg-zinc-700 px-3 text-xs text-zinc-400" title="Chưa có — để dành cho sau">
                        16:9
                      </span>
                    </div>
                    {scenePromptError && <span className="text-xs text-red-400">{scenePromptError}</span>}
                  </div>
                  )}

                  {!timelineOpen && <div className="h-px bg-zinc-800" />}

                  {!promptBarCollapsed &&
                    (timelineOpen ? (
                      // SỬA (phản hồi thật user, gửi ảnh mẫu khung timeline topview.ai: "nhấn vào play thì
                      // ẩn ô viết prompt đi và hiện lên ô đã khoanh", sau đó "làm các khung như hình anh
                      // gửi" — dựng ĐẦY ĐỦ các khung con khớp đúng ảnh mẫu (Scene/Add to Timeline, cụm
                      // |</play/>|, xoá, "Auto keyframe"/"Snap", Current frame, Frame rate/Zoom/Start/End,
                      // thước thời gian có vạch giây + playhead, mỗi hàng camera/nhân vật có chevron +
                      // hàng con Transform/Motion kèm chấm thoi keyframe) — vẫn CHỈ GIAO DIỆN (xác nhận qua
                      // AskUserQuestion), CHƯA ghi/kéo keyframe thật. Hàng camera/nhân vật + nhãn Motion
                      // dùng ĐÚNG dữ liệu thật đã có (cameraList/characters/activeMotionByChar/
                      // MOTION_LABELS), không bịa — chỉ vị trí chấm thoi/playhead là minh hoạ tĩnh.
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                          {/* SỬA (phản hồi thật user: "ẩn toàn bộ các khối này đi" — hàng chip chứa nút
                              Play (nơi mở khung timeline này) giờ bị ẩn luôn, không còn cách nào bấm lại
                              để THOÁT khung timeline nữa — thêm nút "✕" riêng ngay trong khung này, luôn
                              thấy được dù hàng chip phía trên có ẩn hay không). */}
                          <button
                            type="button"
                            onClick={() => setTimelineOpen(false)}
                            title="Đóng timeline"
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                          >
                            ✕
                          </button>
                          <span className="rounded-md bg-zinc-800 px-2 py-1 font-medium text-white">Scene</span>
                          <button type="button" className="rounded-md px-2 py-1 text-zinc-500 hover:text-zinc-300">
                            Add to Timeline
                          </button>
                          <div className="mx-1 h-4 w-px bg-zinc-700" />
                          <button type="button" title="Về đầu" className="text-zinc-400 hover:text-zinc-200">
                            |&lt;
                          </button>
                          <button
                            type="button"
                            onClick={handleToggleTimelinePlayback}
                            title={timelinePlaying ? "Dừng" : "Phát"}
                            className="flex h-6 w-6 items-center justify-center rounded-full bg-zinc-700 hover:bg-zinc-600"
                          >
                            {timelinePlaying ? "⏸" : "▶"}
                          </button>
                          <button type="button" title="Về cuối" className="text-zinc-400 hover:text-zinc-200">
                            &gt;|
                          </button>
                          <button type="button" title="Xoá" className="text-zinc-500 hover:text-red-400">
                            🗑
                          </button>
                          {/* SỬA (phản hồi thật user: "bỏ nút auto keyframe và snap đi") — bỏ hẳn 2
                              checkbox này, không chỉ ẩn, vì đang là UI minh hoạ chưa có logic thật phía
                              sau (xem AskUserQuestion đã xác nhận: chỉ làm giao diện timeline). */}
                          <span className="ml-2 text-zinc-500">Current frame</span>
                          {/* SỬA (phản hồi thật user, video mẫu topview.ai: kéo thước giây) — số này giờ
                              đọc THẬT từ timelineCurrentS * 30fps (trước đây hardcode "0"). */}
                          <span className="rounded bg-zinc-800 px-2 py-0.5">{Math.round(timelineCurrentS * 30)}</span>
                          {/* SỬA (phản hồi thật user, gửi ảnh khoanh: "chuyển các nút này lên cùng dòng
                              Scene") — gộp hàng Frame rate/Zoom/Start/End vào chung 1 hàng với Scene ở
                              trên, không còn là hàng riêng bên dưới nữa. */}
                          <div className="mx-1 h-4 w-px bg-zinc-700" />
                          <span className="text-zinc-500">Frame rate</span>
                          <span className="rounded bg-zinc-800 px-2 py-0.5">30</span>
                          <span className="ml-2 text-zinc-500">Zoom</span>
                          <input type="range" disabled className="h-1 w-16 accent-fuchsia-500" />
                          <span className="ml-auto text-zinc-500">Start</span>
                          <span className="rounded bg-zinc-800 px-2 py-0.5">0.0s</span>
                          <span className="text-zinc-500">End</span>
                          {/* SỬA (phản hồi thật user, gửi video mẫu topview.ai gõ số vào ô End — 10, 3, 30
                              — thấy thước giây kéo dài/ngắn lại ngay) — ô NÀY giờ là input số thật (trước
                              đây <span> tĩnh "30.0s"), điều khiển timelineEndS -> TOTAL_S của IIFE dựng
                              thước/lưới bên dưới. onBlur mới commit (gõ dở không bị ép làm tròn/validate
                              giữa chừng), Enter = commit luôn + blur; tối thiểu 1s để tránh chia 0 ở pctOf. */}
                          <input
                            type="number"
                            min={1}
                            step={1}
                            defaultValue={timelineEndS}
                            key={timelineEndS}
                            onBlur={(e) => {
                              const v = Math.max(1, Math.round(Number(e.target.value) || timelineEndS));
                              setTimelineEndS(v);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                            }}
                            className="w-12 rounded bg-zinc-800 px-1.5 py-0.5 text-right text-xs text-zinc-200 focus:outline-none focus:ring-1 focus:ring-fuchsia-500"
                          />
                          <span className="text-zinc-500">s</span>
                        </div>
                        {/* SỬA (phản hồi thật user, gửi lại đúng ảnh mẫu topview.ai, khoanh đỏ: "thay vào
                            đó là cái này làm như thế này") — đổi hẳn sang bố cục 2 CỘT khớp đúng ảnh mẫu:
                            cột trái CỐ ĐỊNH (tên track + nhãn Transform/Motion), cột phải là lưới thời
                            gian thật (đường kẻ dọc khớp đúng từng vạch giây của thước, chấm thoi keyframe
                            + nhãn Motion đặt ĐÚNG VỊ TRÍ % theo thời gian, không còn nằm xuôi dòng cuối
                            text nữa) — vẫn CHỈ GIAO DIỆN, vị trí keyframe/nhãn Motion là minh hoạ tĩnh
                            (demo 4s/6s/2s..10s), chưa gắn với dữ liệu animation thật nào. TOTAL_S/pctOf là
                            2 hằng số/hàm dùng chung cho cả thước lẫn lưới, đảm bảo luôn khớp % tuyệt đối. */}
                        {(() => {
                          // SỬA (phản hồi thật user: làm ô "End" thành input thật) — TOTAL_S giờ đọc từ
                          // timelineEndS (state) thay vì hằng số 30 cố định — gõ số vào ô End phía trên sẽ
                          // vẽ lại thước giây + mọi % vị trí pill/keyframe trong lưới này ngay.
                          const TOTAL_S = timelineEndS;
                          const pctOf = (s: number) => `${(s / TOTAL_S) * 100}%`;
                          // SỬA (phản hồi thật user, video mẫu topview.ai: "kéo cạnh phải khối Medium Run
                          // để kéo dài/rút ngắn") — thêm `resizeCharUrl` vào kiểu row Motion (CHỈ hàng này
                          // mới kéo-dãn được, Path/Transform giữ nguyên minh hoạ tĩnh như cũ) để chỗ render
                          // bên dưới biết gọi beginMotionResize(charUrl) khi bấm tay cầm ở cạnh phải pill.
                          const tracks: {
                            id: string;
                            name: string;
                            rows: { label: string; keyframeAt?: number; motionLabel?: string; motionStart?: number; motionEnd?: number; resizeCharUrl?: string }[];
                          }[] = [
                              // SỬA (phản hồi thật user: "làm thật chức năng Timeline" — track Transform
                              // của camera trước đây LUÔN vẽ cứng 1 keyframe ở giây 4, không phản ánh gì
                              // thật) — camera CÓ chuỗi đã ghi lại (cameraSequenceByCam, xem
                              // registerCameraSequence) thì hiện 1 dải "Camera move" thật đúng
                              // [start,end], giống hệt cách track Motion hiện dải "Ngồi"; chưa có chuỗi
                              // nào thì để track rỗng (không vẽ keyframe giả nữa).
                              ...cameraList.map((cam) => {
                                const seq = cameraSequenceByCam[cam.id];
                                return {
                                  id: cam.id,
                                  name: cam.name,
                                  rows: seq ? [{ label: "Transform", motionLabel: "Camera move", motionStart: seq.start, motionEnd: seq.end }] : [{ label: "Transform" }],
                                };
                              }),
                              ...characters.map((c) => {
                                const motionKey = activeMotionByChar[c.url] ?? null;
                                const motionLabel = motionKey ? MOTION_LABELS[motionKey] ?? motionKey : undefined;
                                const range = motionRangeByChar[c.url] ?? { start: 0, end: Math.min(8, TOTAL_S) };
                                const rows = [];
                                if (!c.rawScale)
                                  rows.push({ label: "Motion", motionLabel, motionStart: range.start, motionEnd: range.end, resizeCharUrl: motionLabel ? c.url : undefined });
                                // SỬA (phản hồi thật user, gửi ảnh mẫu topview.ai: "khi đã chọn nhân vật vào
                                // path thì xuất hiện ô path") — thêm hàng "Path" riêng (giống hàng Motion,
                                // cùng cơ chế pill motionLabel/motionStart/motionEnd có sẵn) CHỈ khi nhân
                                // vật này ĐANG thật sự được 1 path gán làm đích (pathList[].targetUrl, báo
                                // lên từ setPathTarget) — dùng ĐÚNG dữ liệu thật (có path hay không), chỉ vị
                                // trí/độ dài pill "Path walk" là minh hoạ tĩnh (chưa có tiến trình đi dọc
                                // path thật theo thời gian timeline để vẽ chính xác).
                                // SỬA (phản hồi thật user: "1 path cho phép gán nhiều đích cùng lúc") — hasPath
                                // giờ cũng TRUE nếu nhân vật này là đích PHỤ (secondaryTargetUrls) của 1 path
                                // nào đó, không chỉ đích chính — mỗi đích (chính lẫn phụ) vẫn có hàng "Path" +
                                // pill "Path walk" RIÊNG (pathRangeByChar đã đánh theo characterUrl từ trước).
                                const hasPath = pathList.some((p) => p.targetUrl === c.url || p.secondaryTargetUrls.includes(c.url));
                                // SỬA (phản hồi thật user, gửi ảnh: "path walk chưa điều chỉnh được") — bỏ
                                // hẳn motionStart/motionEnd TĨNH (0,8) — giờ đọc thật từ pathRangeByChar
                                // (mặc định {0, min(8,TOTAL_S)} y hệt Motion) + resizeCharUrl để pill
                                // "Path walk" kéo-dãn/kéo-dời được qua beginMotionResize/beginMotionMove
                                // (xem chỗ render bên dưới phân biệt setter theo r.label === "Path").
                                if (hasPath) {
                                  const pathRange = pathRangeByChar[c.url] ?? { start: 0, end: Math.min(8, TOTAL_S) };
                                  rows.push({
                                    label: "Path",
                                    motionLabel: "Path walk",
                                    motionStart: pathRange.start,
                                    motionEnd: pathRange.end,
                                    resizeCharUrl: c.url,
                                  });
                                }
                                // SỬA (phản hồi thật user: "sao em không làm trên timeline để xem lại" —
                                // track Transform của nhân vật trước đây LUÔN vẽ cứng 1 keyframe giả ở
                                // giây 6 — nhân vật CÓ chuỗi dáng từ video đã ghi lại (poseSequenceByChar,
                                // xem registerPoseSequence) thì hiện 1 dải "Pose video" thật đúng
                                // [start,end], giống hệt cách track Camera hiện dải "Camera move".
                                const poseSeq = poseSequenceByChar[c.url];
                                rows.push(
                                  poseSeq
                                    ? { label: "Transform", motionLabel: "Pose video", motionStart: poseSeq.start, motionEnd: poseSeq.end }
                                    : { label: "Transform" }
                                );
                                return { id: c.url, name: c.name, rows };
                              }),
                            ];
                          // SỬA (phản hồi thật user: "khống chế chiều cao như cho 1 nhân vật thôi, khi có từ
                          // 2 nhân vật trở đi — khi muốn xem ta dùng chuột cuộn lên") — không cho khung
                          // timeline cao thêm vô hạn theo số track nữa. Chiều cao hàng track 1 nhân vật
                          // thường (Motion + Transform, chưa tính tên track) = 2 * ROW_H; cộng thêm 1 ROW_H
                          // cho chính hàng tên track => chốt maxHeight = 3 * ROW_H, phần dư (từ nhân vật/
                          // camera thứ 2 trở đi) nằm trong 1 khối overflow-y-auto DUY NHẤT bọc CẢ 2 cột
                          // (tên track + lưới thời gian) để cuộn chuột luôn khớp hàng giữa 2 cột — không
                          // tách 2 vùng cuộn riêng (sẽ lệch hàng khi cuộn). Ruler (thước giây) nằm NGOÀI
                          // vùng cuộn này nên luôn cố định phía trên.
                          // SỬA (phản hồi thật user: giảm liên tiếp h-12→h-10→h-8, tăng lại dần h-8→h-10→
                          // h-11→h-12, rồi "giảm chiều cao ... đang cao" — lùi về h-9).
                          // SỬA tiếp (phản hồi thật user, gửi ảnh 2 nhân vật Nữ_5/Nam_4: "khi có từ 2 nhân
                          // vật thì giảm chiều cao của các ô TÊN NHÂN VẬT xuống để thêm dòng tên nhân vật
                          // tiếp theo", sau đó "các ô Motion và Transform cũng giảm" — áp dụng CÙNG mức giảm
                          // cho cả 3 loại hàng khi có từ 2 track trở lên, không chỉ riêng hàng tên nữa).
                          // SỬA tiếp (phản hồi thật user, khoanh đỏ cả khối: "tăng chiều cao cho toàn bộ
                          // khối này") — tăng vùng cuộn hiển thị (scrollMaxHeight) để thấy được nhiều track
                          // hơn 1 nhân vật trước khi phải cuộn, không đụng tới chiều cao từng hàng.
                          const ROW_H = 36; // px, khớp h-9 — chiều cao mặc định khi chỉ có 1 track
                          const COMPACT_ROW_H = 24; // chiều cao khi có từ 2 track trở lên (tên/Motion/Transform đều giảm)
                          const trackRowH = tracks.length > 1 ? COMPACT_ROW_H : ROW_H;
                          const NAME_ROW_H = trackRowH;
                          const scrollMaxHeight = ROW_H * 5;
                          return (
                            <div className="relative text-xs">
                              <div className="flex">
                                <div className="h-7 w-28 shrink-0" />
                                <div data-timeline-ruler className="min-w-0 flex-1 border-l border-zinc-800">
                                  {/* SỬA (phản hồi thật user, video mẫu topview.ai: "khi thanh trượt thời
                                      gian trượt qua thời gian chuyển động nhân vật phải dừng" — bấm/kéo vào
                                      thước giây để scrub playhead) — thước giây giờ bấm/kéo được
                                      (onPointerDown = handleRulerPointerDown, cursor-pointer báo hiệu bấm
                                      được), không còn thuần minh hoạ tĩnh như trước. */}
                                  <div
                                    onPointerDown={handleRulerPointerDown}
                                    className="flex h-7 cursor-pointer items-end border-b border-zinc-800 text-[10px] text-zinc-600"
                                  >
                                    {Array.from({ length: TOTAL_S / 2 + 1 }, (_, i) => i * 2).map((s) => (
                                      <span key={s} className="flex-1 border-l border-zinc-800 pl-1">
                                        {s}s
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              </div>
                              <div className="flex overflow-y-auto" style={{ maxHeight: tracks.length > 0 ? `${scrollMaxHeight}px` : undefined }}>
                                <div className="w-28 shrink-0">
                                  {tracks.length === 0 && <p className="py-2 text-center text-[11px] text-zinc-600">Chưa có camera/nhân vật nào.</p>}
                                  {tracks.map((t) => (
                                    <div key={t.id}>
                                      <div className="flex items-center gap-1 text-zinc-200" style={{ height: `${NAME_ROW_H}px` }}>
                                        <span className="text-zinc-500">▾</span>
                                        <span className="truncate">{t.name}</span>
                                      </div>
                                      {t.rows.map((r) => (
                                        <div key={r.label} className="flex items-center pl-4 text-zinc-500" style={{ height: `${trackRowH}px` }}>
                                          {r.label}
                                        </div>
                                      ))}
                                    </div>
                                  ))}
                                </div>
                                <div
                                  data-timeline-grid
                                  onPointerDown={handleRulerPointerDown}
                                  className="relative min-w-0 flex-1 cursor-pointer border-l border-zinc-800"
                                >
                                  {/* SỬA (phản hồi thật user, video mẫu topview.ai) — playhead giờ bám
                                      ĐÚNG vị trí timelineCurrentS thật (trước đây minh hoạ tĩnh ở 9.28s cố
                                      định) — kéo dài suốt chiều cao toàn bộ track bên dưới. */}
                                  <div
                                    className="pointer-events-none absolute inset-y-0 z-10 w-px bg-fuchsia-500"
                                    style={{ left: pctOf(timelineCurrentS) }}
                                  />
                                  {tracks.map((t) => (
                                    <div key={t.id}>
                                      <div className="border-b border-zinc-900" style={{ height: `${NAME_ROW_H}px` }} />
                                      {t.rows.map((r) => (
                                        <div key={r.label} className="relative border-b border-zinc-900" style={{ height: `${trackRowH}px` }}>
                                          {r.keyframeAt !== undefined && (
                                            <div
                                              className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-zinc-400 bg-zinc-900"
                                              style={{ left: pctOf(r.keyframeAt) }}
                                            />
                                          )}
                                          {r.motionLabel && r.motionStart !== undefined && r.motionEnd !== undefined && (
                                            <div
                                              onPointerDown={(e) =>
                                                r.resizeCharUrl &&
                                                beginMotionMove(
                                                  e,
                                                  r.resizeCharUrl,
                                                  r.motionStart!,
                                                  r.motionEnd!,
                                                  r.label === "Path" ? setPathRangeByChar : setMotionRangeByChar
                                                )
                                              }
                                              className={`group absolute top-1/2 -translate-y-1/2 truncate rounded bg-fuchsia-600/30 px-1.5 py-0.5 text-[10px] text-fuchsia-300 ${
                                                r.resizeCharUrl ? "cursor-grab active:cursor-grabbing" : ""
                                              }`}
                                              style={{ left: pctOf(r.motionStart), width: pctOf(r.motionEnd - r.motionStart) }}
                                            >
                                              {r.motionLabel}
                                              {/* SỬA (phản hồi thật user, video mẫu topview.ai: "bấm giữ
                                                  cạnh phải khối Medium Run rồi kéo qua-lại để kéo dài/rút
                                                  ngắn thời lượng" — giống hệt Premiere/CapCut) — tay cầm
                                                  RIÊNG ở mép phải pill, cursor ew-resize, chỉ hiện rõ khi
                                                  hover pill (group-hover) để không rối mắt lúc bình thường.
                                                  CHỈ render khi pill này có resizeCharUrl (Motion thật của
                                                  1 nhân vật đang chạy — Path/pill minh hoạ khác không có). */}
                                              {r.resizeCharUrl && (
                                                <div
                                                  onPointerDown={(e) =>
                                                    beginMotionResize(
                                                      e,
                                                      r.resizeCharUrl!,
                                                      r.motionStart!,
                                                      r.motionEnd!,
                                                      r.label === "Path" ? setPathRangeByChar : setMotionRangeByChar
                                                    )
                                                  }
                                                  className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize rounded-r bg-fuchsia-300/0 group-hover:bg-fuchsia-300/60 hover:!bg-fuchsia-200"
                                                />
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    ) : (
                      <textarea
                        value={scenePromptText}
                        onChange={(e) => setScenePromptText(e.target.value)}
                        // SỬA (phản hồi thật user, gửi ảnh: "ô viết prompt chỉ hiện 1 dòng mặc dù bên dưới
                        // vẫn còn trống nhiều, khó kiểm tra lại prompt" — rows=1 ép ô chỉ cao đúng 1 dòng,
                        // prompt dài (nhiều câu, nhiều giai đoạn camera) bị cuộn ẩn mất, không xem lại được
                        // toàn bộ — tăng lên 5 dòng, khớp đúng khoảng trống đã có sẵn trong khung prompt,
                        // cho phép cuộn dọc nếu còn dài hơn nữa (overflow-y-auto) thay vì bị cắt cứng.
                        rows={5}
                        className="w-full resize-none overflow-y-auto bg-transparent text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
                        placeholder={
                          scenePromptImageFile
                            ? bgUploading
                              ? `Đang tải "${scenePromptImageFile.name}" lên...`
                              : `Đã đính kèm "${scenePromptImageFile.name}"...`
                            : backgroundUrl
                              ? "Mô tả cảnh muốn AI tự thêm nhân vật..."
                              : "Đính kèm ảnh rồi mô tả cảnh muốn AI tự dựng..."
                        }
                      />
                    ))}
                </div>

                {!timelineOpen && !promptBarCollapsed && (
                  <div className="flex w-36 shrink-0 flex-col gap-3">
                    <div
                      className="flex flex-col overflow-hidden rounded-2xl border border-fuchsia-500/60 bg-black"
                      style={{ boxShadow: "0 0 10px -2px rgba(217,70,239,0.6)" }}
                    >
                      {/* SỬA (phản hồi thật user, khoanh đỏ cả khối chip/textarea/toggle/Tạo: "cho chiều
                          cao của các khối này giảm xuống 1 ít", rồi "giảm tiếp") — giảm padding dọc
                          (py-2.5 → py-2 → py-1.5) của 3 nút toggle + nút Tạo, cộng với rows=1 ở textarea
                          phía trên — hạ chiều cao tổng thể cả khối mà không đổi bố cục. */}
                      <button
                        type="button"
                        onClick={() => router.push("/video-tu-y-tuong?tab=hinh-anh")}
                        className="px-4 py-1.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        hình ảnh
                      </button>
                      <div className="h-px bg-zinc-700" />
                      <button
                        type="button"
                        onClick={() => router.push("/video-tu-y-tuong?tab=video")}
                        className="px-4 py-1.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        video
                      </button>
                      <div className="h-px bg-zinc-700" />
                      <button type="button" className="bg-zinc-200 px-4 py-1.5 text-sm font-medium text-zinc-900">
                        3D Builder
                      </button>
                    </div>

                    {/* THÊM (phản hồi thật user: "...không xem lại được" — chuỗi camera (tiến vào/orbit/
                        cut-to) AI vừa dựng xong trước đây mất luôn, không gọi lại được — nút này chỉ hiện
                        khi đã có 1 chuỗi vừa chạy, bấm lại chạy ĐÚNG y hệt, không cần gõ lại prompt/tốn
                        thêm tiền AI). */}
                    {lastCameraSequence.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          stageRef.current
                            ?.playCameraSequenceWhenReady(lastCameraSequence)
                            .then((result) => registerCameraSequence(result, lastCameraSequence))
                        }
                        title="Xem lại đúng chuyển động camera vừa chạy"
                        className="rounded-xl border border-zinc-700 px-3 py-1.5 text-sm font-medium text-zinc-300 hover:border-fuchsia-500 hover:text-zinc-100"
                      >
                        ▶ Xem lại
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleScenePromptSubmit}
                      disabled={scenePromptLoading || (!scenePromptImageFile && !backgroundUrl && !cameraRefVideoFile)}
                      style={{ boxShadow: "0 0 32px -3px rgba(217,70,239,0.8)" }}
                      className="rounded-2xl border-2 border-fuchsia-500 bg-fuchsia-500/20 py-1.5 text-base font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {scenePromptLoading ? "Đang tạo..." : "Tạo"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Cột phải — thông số. ẨN HẲN dưới md, xem ngăn kéo "right" ở cuối file. */}
        <div className="hidden w-80 shrink-0 overflow-y-auto border-l border-zinc-800 px-4 pb-4 pt-14 text-sm md:block">
          {cameraPreviewSection}
          {cameraPanelBody ?? characterPanelBody ?? pathPanelBody ?? rightPanelBody}
        </div>
      </div>

      {/* SỬA (phản hồi thật user: "vẫn còn khối đen ngoài" — xác nhận qua AskUserQuestion: ý chỉ dải đen
          ngang HẾT CHIỀU RỘNG MÀN HÌNH (bản trước đặt khối prompt làm 1 ROW RIÊNG, sibling SAU `<div
          className="flex min-h-0 flex-1">` 3 cột trái/giữa/phải — nên nó trải full page width, nằm lan
          cả xuống dưới dải icon trái lẫn panel phải, tạo cảm giác 1 "khối đen" tách biệt cắt ngang màn
          hình, khác hẳn bố cục gốc bên "Video từ ý tưởng" (trang đó CHỈ 1 cột, không có dải icon/panel 2
          bên nên không gặp vấn đề này). Fix đúng gốc: dời hẳn khối này vào BÊN TRONG cột giữa (khung 3D,
          xem {`<div className="relative flex min-w-0 flex-1 ...">`} phía trên) — absolute ghim đáy CỘT
          GIỮA (không phải đáy toàn trang), width tự giới hạn đúng bằng cột giữa, không còn lan ra ngoài
          dải icon/panel 2 bên nữa — xem bản chèn thật ở ngay trước thẻ đóng cột giữa bên trên. */}

      {/* Thanh tab ngang DƯỚI CÙNG — chỉ hiện trên di động (dưới md), thay cho dải icon dọc bên trái vốn
          chiếm quá nhiều chiều rộng màn hình hẹp. Bấm vào 1 tab mở ngăn kéo toàn màn hình tương ứng. */}
      <nav className="flex shrink-0 items-center justify-around overflow-x-auto border-t border-zinc-800 bg-black px-1 py-1.5 md:hidden">
        {LEFT_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => {
              setActiveTab(tab.key);
              setMobileDrawer("left");
            }}
            className={`flex shrink-0 flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[10px] ${
              mobileDrawer === "left" && activeTab === tab.key ? "text-fuchsia-400" : "text-zinc-400"
            }`}
          >
            <span className="text-base leading-none">{tab.icon}</span>
            {tab.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setMobileDrawer("right")}
          className={`flex shrink-0 flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[10px] ${
            mobileDrawer === "right" ? "text-fuchsia-400" : "text-zinc-400"
          }`}
        >
          <span className="text-base leading-none">⚙</span>
          Thông số
        </button>
      </nav>

      {/* Ngăn kéo toàn màn hình trên di động — hiện đúng nội dung leftPanelBody/rightPanelBody, cùng 1
          nguồn với cột cố định desktop phía trên, không viết trùng. */}
      {mobileDrawer !== "none" && (
        <div className="fixed inset-0 z-40 flex flex-col bg-black md:hidden">
          <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 px-4 py-3">
            <span className="text-sm font-semibold text-zinc-200">
              {mobileDrawer === "left" ? LEFT_TABS.find((t) => t.key === activeTab)?.label : characterPanelBody ? "Thông số nhân vật" : "Thông số"}
            </span>
            <button type="button" onClick={() => setMobileDrawer("none")} className="text-zinc-400 hover:text-zinc-100">
              ✕
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 text-sm">
            {/* SỬA (khử rò rỉ WebGL context — xem chú thích đầy đủ ở khai báo cameraPreviewSection phía
                trên) — KHÔNG render cameraPreviewSection ở đây nữa. Cột desktop (`hidden md:block`) vẫn ở
                trong DOM dù đang ẩn bằng CSS trên màn hình hẹp, nên nếu render CÙNG cameraPreviewSection
                (chứa <div ref={setCameraPreviewEl}>) ở CẢ ngăn kéo di động NÀY, sẽ có 2 phần tử DOM cùng
                lúc tranh nhau 1 callback ref — quay lại ĐÚNG lỗi rò rỉ renderer/context vừa sửa. Ngăn kéo di
                động tạm thời không có ô "Camera preview" trực tiếp (vẫn đủ dropdown/Transform/Lens/Look-at
                để chỉnh); xem preview đầy đủ qua cột desktop. */}
            {mobileDrawer === "left" ? leftPanelBody : (cameraPanelBody ?? characterPanelBody ?? pathPanelBody ?? rightPanelBody)}
          </div>
        </div>
      )}

      {/* SỬA (phản hồi thật user: "làm thêm nút 1 chọn vị trí... xác nhận qua AskUserQuestion: mở khung
          xem trước giống hệt modal bên Video từ ý tưởng" — modal đó bên kia nhúng RIÊNG 1 bản 3D vì trang
          đó không có khung 3D thường trực; 3D Builder LUÔN có sẵn khung 3D thật ở giữa trang rồi, nên
          modal này chỉ cần phóng to ảnh 2D gốc để đối chiếu, không nhúng thêm bản 3D thứ 2 (trùng lặp). */}
      {sceneViewerOpen && backgroundUrl && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 p-6" onClick={() => setSceneViewerOpen(false)}>
          <div className="relative max-h-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setSceneViewerOpen(false)}
              title="Đóng"
              className="absolute -right-2 -top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-zinc-900 text-sm text-white shadow hover:bg-zinc-700"
            >
              ✕
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={backgroundUrl} alt="" className="max-h-[80vh] max-w-full rounded-lg border border-zinc-700 object-contain" />
            <p className="mt-2 text-center text-xs text-zinc-400">
              Khung 3D chính giữa trang đã dựng theo đúng ảnh này — đóng lại để xem/chỉnh tiếp bên đó.
            </p>
          </div>
        </div>
      )}

      {/* THÊM (tính năng "click điểm khớp tay trên ảnh 2D + độ sâu" — xem ghi chú đầy đủ ở ARM_CLICK_STEPS)
          — modal hiện ảnh gốc, hướng dẫn click tuần tự 6 điểm, có đánh dấu chấm tròn + nhãn tại mỗi điểm đã
          click, nút "Hoàn tác" sửa điểm click sai mà không cần click lại từ đầu. */}
      {armClickModal && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 p-6">
          <div className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
              <h2 className="text-sm font-semibold text-zinc-100">Click khớp tay trên ảnh</h2>
              <button
                type="button"
                onClick={() => setArmClickModal(null)}
                title="Đóng"
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                ✕
              </button>
            </div>
            <div className="overflow-y-auto p-5">
              <p className="mb-3 text-xs text-zinc-400">
                {armClickModal.step < ARM_CLICK_STEPS.length
                  ? `Bấm ${armClickModal.step + 1}/6: ${ARM_CLICK_STEPS[armClickModal.step].label}`
                  : "Đã đủ 6 điểm — kiểm tra lại rồi bấm Tính toán & áp dụng."}
              </p>
              <div className="relative inline-block">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={armClickModal.imageUrl}
                  alt=""
                  onClick={handleArmClickImageClick}
                  className="max-h-[60vh] max-w-full cursor-crosshair rounded-lg border border-zinc-700"
                />
                {ARM_CLICK_STEPS.map(
                  (s, i) =>
                    armClickModal.points[s.key] && (
                      <div
                        key={s.key}
                        className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center"
                        style={{ left: `${armClickModal.points[s.key]!.x * 100}%`, top: `${armClickModal.points[s.key]!.y * 100}%` }}
                      >
                        <div className="h-3 w-3 rounded-full border-2 border-fuchsia-400 bg-fuchsia-500/70" />
                        <span className="mt-0.5 rounded bg-black/70 px-1 text-[9px] text-white">{i + 1}</span>
                      </div>
                    )
                )}
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleArmClickUndo}
                  disabled={armClickModal.step === 0 || armClickLoading}
                  className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-fuchsia-500 disabled:opacity-40"
                >
                  ↩ Hoàn tác điểm cuối
                </button>
                {armClickModal.step >= ARM_CLICK_STEPS.length && (
                  <button
                    type="button"
                    onClick={handleArmClickSubmit}
                    disabled={armClickLoading}
                    className="rounded-lg bg-fuchsia-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-fuchsia-500 disabled:opacity-50"
                  >
                    {armClickLoading ? "Đang tính toán..." : "Tính toán & áp dụng"}
                  </button>
                )}
              </div>
              {armClickError && <p className="mt-2 text-xs text-red-400">{armClickError}</p>}
            </div>
          </div>
        </div>
      )}

      {/* THÊM (Phase 3 — hỗ trợ video nhiều người) — modal vẽ khung (kéo-thả) quanh từng người trên 1
          khung hình đại diện của video TRƯỚC khi upload. Cùng khung hiển thị % vị trí như armClickModal ở
          trên, chỉ khác là vẽ HÌNH CHỮ NHẬT (kéo-thả) thay vì click 1 điểm. */}
      {mocapBoxDrawModal && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 p-6">
          <div className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
              <h2 className="text-sm font-semibold text-zinc-100">Vẽ khung quanh từng người</h2>
              <button
                type="button"
                onClick={() => setMocapBoxDrawModal(null)}
                title="Đóng"
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                ✕
              </button>
            </div>
            <div className="overflow-y-auto p-5">
              <p className="mb-3 text-xs text-zinc-400">
                Kéo-thả chuột để vẽ 1 khung quanh mỗi người (tối đa {MOCAP_MAX_PERSONS}). Đã vẽ:{" "}
                {mocapBoxDrawModal.boxes.length}/{MOCAP_MAX_PERSONS}.
              </p>
              <div className="relative inline-block select-none">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={mocapBoxDrawModal.frameUrl}
                  alt=""
                  draggable={false}
                  onMouseDown={handleBoxDrawMouseDown}
                  onMouseMove={handleBoxDrawMouseMove}
                  onMouseUp={handleBoxDrawMouseUp}
                  className="max-h-[60vh] max-w-full cursor-crosshair rounded-lg border border-zinc-700"
                />
                {mocapBoxDrawModal.boxes.map((b, i) => (
                  <div
                    key={i}
                    className="pointer-events-none absolute border-2 border-fuchsia-400 bg-fuchsia-500/10"
                    style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.width * 100}%`, height: `${b.height * 100}%` }}
                  >
                    <span className="pointer-events-auto absolute -top-2.5 -left-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-fuchsia-500 text-[10px] font-bold text-white">
                      {i + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleBoxDrawRemove(i)}
                      title="Xoá khung này"
                      className="pointer-events-auto absolute -top-2.5 -right-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-800 text-[10px] text-white hover:bg-red-600"
                    >
                      ✕
                    </button>
                  </div>
                ))}
                {mocapBoxDrawModal.drawStart && mocapBoxDrawModal.drawCur && (
                  <div
                    className="pointer-events-none absolute border-2 border-dashed border-fuchsia-300 bg-fuchsia-500/10"
                    style={{
                      left: `${Math.min(mocapBoxDrawModal.drawStart.x, mocapBoxDrawModal.drawCur.x) * 100}%`,
                      top: `${Math.min(mocapBoxDrawModal.drawStart.y, mocapBoxDrawModal.drawCur.y) * 100}%`,
                      width: `${Math.abs(mocapBoxDrawModal.drawCur.x - mocapBoxDrawModal.drawStart.x) * 100}%`,
                      height: `${Math.abs(mocapBoxDrawModal.drawCur.y - mocapBoxDrawModal.drawStart.y) * 100}%`,
                    }}
                  />
                )}
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMocapBoxDrawModal(null)}
                  className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-fuchsia-500"
                >
                  Huỷ
                </button>
                <button
                  type="button"
                  onClick={handleBoxDrawConfirm}
                  disabled={mocapBoxDrawModal.boxes.length < 2}
                  className="rounded-lg bg-fuchsia-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-fuchsia-500 disabled:opacity-50"
                >
                  Xác nhận {mocapBoxDrawModal.boxes.length} người
                </button>
                {mocapBoxDrawModal.boxes.length === 1 && (
                  <span className="text-[11px] text-zinc-500">Cần vẽ ít nhất 2 khung mới tính là nhiều người.</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* THÊM (Phase 3 — hỗ trợ video nhiều người) — bảng khách TỰ GÁN nhân vật cho từng người xử lý xong
          (đúng quyết định đã chốt: KHÔNG tự động tạo/gán nhân vật). Người lỗi hiện cảnh báo riêng — job vẫn
          "xong" nếu còn ít nhất 1 người OK (xem lib/mocap-jobs.ts). */}
      {mocapAssignModal && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 p-6">
          <div className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
              <h2 className="text-sm font-semibold text-zinc-100">Gán chuyển động cho từng người</h2>
              <button
                type="button"
                onClick={() => setMocapAssignModal(null)}
                title="Đóng"
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                ✕
              </button>
            </div>
            <div className="overflow-y-auto p-5">
              <div className="space-y-3">
                {mocapAssignModal.persons.map((p) => (
                  <div key={p.personIndex} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-2.5">
                    <p className="mb-1.5 text-xs font-medium text-zinc-200">Người {p.personIndex}</p>
                    {p.status === "done" && p.outputGlbUrl ? (
                      <select
                        value={mocapAssignSelections[p.personIndex] ?? ""}
                        onChange={(e) =>
                          setMocapAssignSelections((prev) => ({ ...prev, [p.personIndex]: e.target.value }))
                        }
                        className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200"
                      >
                        <option value="">— Chọn nhân vật —</option>
                        {characters.map((c) => (
                          <option key={c.url} value={c.url}>
                            {c.name}
                          </option>
                        ))}
                        <option value="__NEW__">+ Tạo nhân vật mới</option>
                      </select>
                    ) : (
                      <p className="text-xs text-amber-400">⚠ Không xử lý được{p.errorMessage ? `: ${p.errorMessage}` : ""}</p>
                    )}
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={handleMocapAssignConfirm}
                className="mt-4 w-full rounded-lg bg-fuchsia-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-fuchsia-500"
              >
                Xác nhận
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SỬA (phản hồi thật user, video mẫu topview.ai: dialog "Render preview" — Output type Image/Video,
          Camera, Current frame/Frame range, Resolution, Aspect ratio, Cancel/Download/"Send to canvas") —
          bấm nút "⬇ Export" ở header mở dialog này thay vì xuất ảnh ngay như trước (xem
          handleOpenExportModal). Video CHƯA xuất thật được (cần ghi hình nhiều khung hình liên tục — việc
          lớn hơn hẳn, để sau nếu cần) — vẫn hiện đủ UI Output type/Frame range cho khớp bản mẫu, nhưng nút
          Download/"Send to canvas" disable + có dòng chú thích khi đang ở chế độ Video. */}
      {exportModalOpen && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 p-6" onClick={() => setExportModalOpen(false)}>
          <div
            className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
              <h2 className="text-sm font-semibold text-zinc-100">Render preview</h2>
              <button type="button" onClick={() => setExportModalOpen(false)} className="text-zinc-400 hover:text-white">
                ✕
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5 sm:flex-row">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border border-zinc-800 bg-black">
                  {exportOutputType === "image" ? (
                    exportResultUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={exportResultUrl} alt="" className="max-h-full max-w-full object-contain" />
                    ) : (
                      <p className="text-xs text-zinc-600">{exportRendering ? "Đang render..." : "Chưa có camera nào để render"}</p>
                    )
                  ) : (
                    <>
                      {/* SỬA (phản hồi thật user: "khi đang render video chưa xuất hiện trong render
                          preview chỉ thấy khi đã render xong" — muốn thấy TRỰC TIẾP khung hình đang ghi) —
                          div này LUÔN có mặt khi ở chế độ Video (không chỉ lúc exportRendering=true) để
                          videoPreviewContainerRef gắn sẵn từ đầu, tránh lỗi timing (ref null) khi
                          handleRenderExportVideo mount canvas vào ngay đầu hàm, trước khi React kịp
                          render lại theo exportRendering. Ẩn bằng CSS (hidden) khi không render, không gỡ
                          khỏi cây DOM. */}
                      <div
                        ref={videoPreviewContainerRef}
                        className={`flex h-full w-full items-center justify-center ${exportRendering ? "" : "hidden"}`}
                      />
                      {exportRendering && exportVideoProgress && (
                        <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-black/70 px-2 py-1 text-[10px] text-zinc-200">
                          {exportVideoProgress}
                        </div>
                      )}
                      {!exportRendering &&
                        (exportVideoUrl ? (
                          <>
                            {/* SỬA (phản hồi thật user: "video đã xuất hiện trong render view mình chưa
                                có nút tắt video đó đi" — nút ✕ để đóng video kết quả, quay về trạng thái
                                trống để render lại, KHÔNG phải nút đóng cả dialog "Render preview" (đã có
                                ✕ riêng ở header dialog)). */}
                            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                            <video src={exportVideoUrl} controls className="max-h-full max-w-full object-contain" />
                            <button
                              type="button"
                              onClick={() => setExportVideoUrl(null)}
                              title="Đóng video, render lại"
                              className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-xs text-zinc-200 hover:bg-black/90"
                            >
                              ✕
                            </button>
                          </>
                        ) : exportVideoError ? (
                          <p className="px-6 text-center text-xs text-red-400">⚠ {exportVideoError}</p>
                        ) : (
                          <p className="px-6 text-center text-xs text-zinc-600">Bấm “Render video” để ghi hình.</p>
                        ))}
                    </>
                  )}
                </div>
                <p className="text-[11px] text-zinc-500">
                  {exportOutputType === "image"
                    ? "Render đúng khung hình đang chọn của camera đã chọn."
                    : "Render frames " + exportRangeStart + "–" + exportRangeEnd + " của camera đã chọn."}
                </p>
                {exportOutputType === "video" && (
                  <button
                    type="button"
                    onClick={exportRendering ? handleCancelExportVideo : handleRenderExportVideo}
                    disabled={!exportRendering && !exportCameraId}
                    className={
                      exportRendering
                        ? "rounded-lg border-2 border-red-500 bg-red-500/20 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500/30"
                        : "rounded-lg border-2 border-fuchsia-500 bg-fuchsia-500/20 px-3 py-1.5 text-xs font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                    }
                  >
                    {exportRendering ? "⏹ Dừng render" : "Render video"}
                  </button>
                )}
              </div>
              <div className="flex w-full shrink-0 flex-col gap-4 sm:w-56">
                <div>
                  <p className="mb-1.5 text-[11px] text-zinc-500">Output type</p>
                  <div className="flex overflow-hidden rounded-lg border border-zinc-700">
                    {(["image", "video"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setExportOutputType(t)}
                        className={`flex-1 px-3 py-1.5 text-xs font-medium capitalize ${
                          exportOutputType === t ? "bg-fuchsia-500 text-white" : "text-zinc-300 hover:bg-zinc-800"
                        }`}
                      >
                        {t === "image" ? "Image" : "Video"}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="mb-1.5 text-[11px] text-zinc-500">Camera</p>
                  <select
                    value={exportCameraId}
                    onChange={(e) => setExportCameraId(e.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
                  >
                    {/* SỬA (phản hồi thật user: "khi không có camera thì lấy màn hình chính để render...
                        có camera thì chọn camera nào thì tuỳ chọn") — "Current view" (góc orbit đang xem
                        trong khung 3D chính) LUÔN có mặt trong danh sách, không chỉ hiện khi chưa đặt
                        camera nào — vẫn chọn được dù đã có camera thật, đúng ý "tuỳ chọn". */}
                    <option value={EXPORT_CURRENT_VIEW_ID}>Current view</option>
                    {cameraList.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                {exportOutputType === "image" ? (
                  <div>
                    <p className="mb-1.5 text-[11px] text-zinc-500">Current frame</p>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min={0}
                        max={Math.round(timelineEndS * 30)}
                        value={exportFrame}
                        onChange={(e) => setExportFrame(Number(e.target.value))}
                        className="h-1 flex-1 accent-fuchsia-500"
                      />
                      <input
                        type="number"
                        min={0}
                        value={exportFrame}
                        onChange={(e) => setExportFrame(Number(e.target.value) || 0)}
                        className="w-14 rounded border border-zinc-700 bg-zinc-800 px-1.5 py-1 text-right text-xs text-zinc-200"
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <p className="mb-1.5 text-[11px] text-zinc-500">Frame range</p>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        value={exportRangeStart}
                        onChange={(e) => setExportRangeStart(Number(e.target.value) || 0)}
                        className="w-16 rounded border border-zinc-700 bg-zinc-800 px-1.5 py-1 text-right text-xs text-zinc-200"
                      />
                      <span className="text-xs text-zinc-500">–</span>
                      <input
                        type="number"
                        min={0}
                        value={exportRangeEnd}
                        onChange={(e) => setExportRangeEnd(Number(e.target.value) || 0)}
                        className="w-16 rounded border border-zinc-700 bg-zinc-800 px-1.5 py-1 text-right text-xs text-zinc-200"
                      />
                    </div>
                  </div>
                )}
                <div>
                  <p className="mb-1.5 text-[11px] text-zinc-500">Resolution</p>
                  <select
                    value={exportResolutionKey}
                    onChange={(e) => setExportResolutionKey(e.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
                  >
                    {EXPORT_RESOLUTIONS.map((r) => {
                      // SỬA (lỗi thật phát hiện lúc test: cả 3 option "720p/1080p/1440p" đều hiện CÙNG 1
                      // kích thước — dùng nhầm getExportSize() đọc theo exportResolutionKey ĐANG CHỌN cho
                      // MỌI option, thay vì tính riêng theo height của TỪNG option r đang render) — tính
                      // width riêng cho từng mức theo ĐÚNG công thức getExportSize (aspect hiện tại × r.height).
                      const aspect = EXPORT_ASPECTS.find((a) => a.key === exportAspectKey)?.ratio ?? 16 / 9;
                      const width = Math.round((r.height * aspect) / 2) * 2;
                      return (
                        <option key={r.key} value={r.key}>
                          {r.label} · {width}×{r.height}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <p className="mb-1.5 text-[11px] text-zinc-500">Aspect ratio</p>
                  <select
                    value={exportAspectKey}
                    onChange={(e) => setExportAspectKey(e.target.value)}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-xs text-zinc-200 focus:border-fuchsia-500 focus:outline-none"
                  >
                    {EXPORT_ASPECTS.map((a) => (
                      <option key={a.key} value={a.key}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-5 py-3">
              <button
                type="button"
                onClick={() => setExportModalOpen(false)}
                className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:border-fuchsia-500"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={exportOutputType === "image" ? !exportResultUrl : !exportVideoUrl}
                onClick={exportOutputType === "image" ? handleDownloadExportImage : handleDownloadExportVideo}
                className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-200 hover:border-fuchsia-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Download
              </button>
              {/* SỬA ("có" — xuất Video) — "Send to canvas" chỉ áp dụng ảnh tĩnh (ô đính kèm prompt chỉ
                  nhận ảnh) — ẩn hẳn khi đang ở chế độ Video thay vì disable mập mờ, cho rõ ràng không phải
                  lỗi. */}
              {exportOutputType === "image" && (
                <button
                  type="button"
                  disabled={!exportResultUrl}
                  onClick={handleSendExportToCanvas}
                  className="rounded-lg border-2 border-fuchsia-500 bg-fuchsia-500/20 px-3 py-1.5 text-xs font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Send to canvas
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
