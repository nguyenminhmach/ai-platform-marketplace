"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth-context";
import { uploadImageDirect } from "@/lib/upload-direct";
import {
  LocationPositionStage3D,
  type PositionedCharacter,
  type LocationPositionStage3DHandle,
  type CameraTransformInfo,
  type PathTransformInfo,
} from "@/components/LocationPositionStage3D";
import { LightSphereModal, type LightSettings } from "@/components/story-video/LightSphereModal";
import { MotionThumbnail } from "@/components/MotionThumbnail";

// Trang "3D Builder" — công cụ dàn cảnh 3D ĐỘC LẬP (không phụ thuộc luồng "Video từ ý tưởng"), tham
// khảo bố cục TopView Film Studio khách gửi: trái = công cụ (Characters...), giữa = khung 3D, phải =
// thông số (Camera preview/3D Scene/Background/Global lighting/Display), dưới = thanh prompt/timeline
// (placeholder, chưa làm — xem kế hoạch đã lưu). Tái dùng tối đa phần 3D đã có: LocationPositionStage3D
// (dựng khối 3D + đặt/kéo nhân vật), LightSphereModal (chỉnh ánh sáng), pipeline "Dựng khối 3D" (depth +
// ground mask qua /api/story-video/location-blockout) — không viết lại logic 3D/Fal.ai nào từ đầu.

type LeftTab = "objects" | "characters" | "props" | "cameras" | "camera-moves" | "motions";

const LEFT_TABS: { key: LeftTab; label: string; icon: string }[] = [
  { key: "objects", label: "Objects", icon: "◇" },
  { key: "characters", label: "Characters", icon: "☺" },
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
  const [activeTab, setActiveTab] = useState<LeftTab>("characters");

  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null);
  const [depthImageUrl, setDepthImageUrl] = useState<string | null>(null);
  const [groundMaskUrl, setGroundMaskUrl] = useState<string | null>(null);
  const [horizonY, setHorizonY] = useState(0.5);
  const [buildingBlockout, setBuildingBlockout] = useState(false);
  const [bgError, setBgError] = useState<string | null>(null);

  // SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: thanh prompt "Create a 3D scene from an uploaded
  // image" — xác nhận qua AskUserQuestion: AI phân tích ảnh + prompt để TỰ đặt nhân vật/camera, xem
  // handleScenePromptSubmit + app/api/story-video/ai-scene-plan/route.ts) — state riêng cho thanh prompt
  // dưới cùng, tách khỏi background chính (khách có thể đã có sẵn ảnh bối cảnh rồi, chỉ cần gõ prompt mà
  // không tải ảnh mới — dùng lại backgroundUrl hiện có trong trường hợp đó).
  const [scenePromptText, setScenePromptText] = useState("");
  const [scenePromptImageFile, setScenePromptImageFile] = useState<File | null>(null);
  const [scenePromptModel, setScenePromptModel] = useState<string>(SCENE_PROMPT_MODELS[0].id);
  const [scenePromptLoading, setScenePromptLoading] = useState(false);
  const [scenePromptError, setScenePromptError] = useState<string | null>(null);

  const [characters, setCharacters] = useState<PositionedCharacter[]>([]);
  const nextCharIdRef = useRef(1);

  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Properties/Transform" kiểu TopView: "bên phải màn hình
  // chưa có thông số của nhân vật") — trạng thái nhân vật ĐANG CHỌN, báo ngược từ LocationPositionStage3D
  // qua onCharacterSelect (component đó tự quản lý việc chọn/bỏ chọn nội bộ, trước giờ không lộ ra ngoài).
  // selectedCharacterUrlRef đi kèm state để tránh race-condition closure-cũ khi đọc trong
  // handleCharacterTransform (xem ghi chú ở đó) — pattern giống hệt các ref khác trong
  // LocationPositionStage3D.tsx (vd attachedCharacterUrlRef).
  const [selectedCharacterUrl, setSelectedCharacterUrl] = useState<string | null>(null);
  const selectedCharacterUrlRef = useRef<string | null>(null);
  const [selectedTransform, setSelectedTransform] = useState<CharacterTransform | null>(null);
  const [charPanelTab, setCharPanelTab] = useState<"properties" | "pose">("properties");
  const [scaleLocked, setScaleLocked] = useState(true);
  const [renamingChar, setRenamingChar] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const selectedChar = characters.find((c) => c.url === selectedCharacterUrl) ?? null;
  // SỬA (phản hồi thật user, gửi ảnh mẫu panel "Path 1 / Apply to / Select target / Select from viewport"
  // của topview.ai — "hãy làm 2 cái này") — trạng thái path ĐANG CHỌN + nhân vật đang gán làm đích, báo
  // ngược từ LocationPositionStage3D qua onPathSelect/onPathTargetChange (cùng pattern selectedCharacterUrl
  // ở trên) — để dựng panel "Apply to" bên phải khi path được chọn.
  const [pathSelected, setPathSelected] = useState(false);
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

  const [lightSettings, setLightSettings] = useState<LightSettings[] | null>(null);
  const [lightModalOpen, setLightModalOpen] = useState(false);

  const [characterLabels, setCharacterLabels] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
  const [cameraList, setCameraList] = useState<{ id: string; name: string }[]>([]);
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
  const [exporting, setExporting] = useState(false);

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
  async function uploadAndBlockoutBackground(file: File): Promise<string> {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const publicUrl = await uploadImageDirect(dataUrl, "/api/outfit-swap/upload", "outfit-swap-uploads");
    setBackgroundUrl(publicUrl);

    // Thử lấy cache trước (GET, không tốn tiền AI) — chỉ gọi POST (có thể tốn tiền) nếu ảnh này
    // chưa từng "Dựng khối 3D" trước đó, y hệt cách VideoTuYTuongClient.tsx đang làm.
    const cacheRes = await fetch(`/api/story-video/location-blockout?imageUrl=${encodeURIComponent(publicUrl)}`);
    const cached = await cacheRes.json();
    if (cached?.depthImageUrl || cached?.groundMaskUrl) {
      setDepthImageUrl(cached.depthImageUrl ?? null);
      setGroundMaskUrl(cached.groundMaskUrl ?? null);
      setHorizonY(typeof cached.horizonY === "number" ? cached.horizonY : 0.5);
    } else {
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
    return publicUrl;
  }

  async function handleBackgroundFile(file: File) {
    if (!user) {
      setBgError("Vui lòng đăng nhập trước");
      return;
    }
    setBgError(null);
    setBuildingBlockout(true);
    try {
      await uploadAndBlockoutBackground(file);
    } catch (err) {
      setBgError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setBuildingBlockout(false);
    }
  }

  // SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: thanh prompt "Create a 3D scene from an uploaded
  // image" — xác nhận qua AskUserQuestion: AI phân tích ảnh + prompt để TỰ đặt nhân vật/camera theo
  // đúng prompt, xem app/api/story-video/ai-scene-plan/route.ts) — bấm gửi trên thanh dưới cùng:
  // 1) có ảnh mới đính kèm thì tải lên + dựng khối 3D (dùng lại uploadAndBlockoutBackground ở trên);
  //    không có ảnh mới thì dùng lại backgroundUrl đang có sẵn (khách chỉ muốn gõ thêm prompt cho ảnh
  //    đã tải trước đó).
  // 2) gọi AI scene-plan với đúng ảnh đó + prompt text.
  // 3) với mỗi nhân vật AI trả về: tìm preset khớp tên loại, thêm vào cảnh ĐÚNG toạ độ AI chọn, rồi gán
  //    động tác (nếu có) — phải ĐỢI 1 nhịp (setTimeout) để LocationPositionStage3D kịp dựng xong
  //    mannequin + tải model (effect "Dựng lại mannequin" chạy sau khi characters state cập nhật, là
  //    bất đồng bộ, gọi setCharacterMotion ngay lập tức sẽ không tìm thấy mixer nào cả).
  // 4) có gợi ý camera thì áp dụng luôn qua handleApplyCamera.
  async function handleScenePromptSubmit() {
    if (!user) {
      setScenePromptError("Vui lòng đăng nhập trước");
      return;
    }
    if (!scenePromptImageFile && !backgroundUrl) {
      setScenePromptError("Cần tải lên 1 ảnh trước (hoặc đã có ảnh bối cảnh sẵn)");
      return;
    }
    setScenePromptError(null);
    setScenePromptLoading(true);
    try {
      const imageUrl = scenePromptImageFile ? await uploadAndBlockoutBackground(scenePromptImageFile) : (backgroundUrl as string);

      const res = await fetch("/api/story-video/ai-scene-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl, prompt: scenePromptText, model: scenePromptModel }),
      });
      const plan = await res.json();
      if (!res.ok) throw new Error(plan.error ?? "AI không dựng được cảnh, thử lại");

      const addedUrls: { url: string; motion: string | null }[] = [];
      for (const spec of plan.characters ?? []) {
        const preset = allCharacterPresets.find((p) => p.label === spec.type) ?? allCharacterPresets[0];
        const url = addCharacterAt(preset, spec.x, spec.y);
        addedUrls.push({ url, motion: spec.motion ?? null });
      }
      if (addedUrls.some((a) => a.motion)) {
        setTimeout(() => {
          for (const { url, motion } of addedUrls) {
            if (!motion) continue;
            stageRef.current?.setCharacterMotion(url, motion);
            setActiveMotionByChar((prev) => ({ ...prev, [url]: motion }));
          }
        }, 1200);
      }
      if (plan.camera) {
        const camPreset = CAMERA_PRESETS.find((c) => c.label === plan.camera);
        if (camPreset) handleApplyCamera(camPreset);
      }
      setScenePromptText("");
      setScenePromptImageFile(null);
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
  function addCharacter(preset: CharacterPreset) {
    // SỬA (phản hồi thật user: "nhân vật 2 khi xuất hiện không chồng lên vị trí của nhân vật 1" — ĐẢO
    // NGƯỢC quyết định cũ "chồng đúng tâm, khách tự kéo ra nếu muốn tách") — nhân vật ĐẦU TIÊN vẫn đứng
    // đúng tâm thảm (x=0.5) như cũ, nhưng từ nhân vật THỨ 2 trở đi tự dàn sang 2 bên luân phiên (phải rồi
    // tới trái, xa dần tâm mỗi 2 người) để không bao giờ chồng khít lên nhân vật đứng trước — y giữ
    // nguyên 0.75 (cùng hàng, chỉ tách theo chiều ngang x). Dùng characters.length HIỆN TẠI (trước khi
    // thêm người mới) để tính thứ tự — nhân vật thứ N (N=1,2,3...) nhận offset ±0.09×ceil(N/2).
    const index = characters.length; // 0 = nhân vật đầu tiên
    const step = 0.09; // ~0.45 world unit mỗi bước — đủ tách 2 nhân vật đứng cạnh nhau không chồng người
    const offsetX = index === 0 ? 0 : (index % 2 === 1 ? 1 : -1) * Math.ceil(index / 2) * step;
    addCharacterAt(preset, Math.max(0.05, Math.min(0.95, 0.5 + offsetX)), 0.75);
  }

  function removeCharacter(url: string) {
    setCharacters((prev) => prev.filter((c) => c.url !== url));
  }

  function handleCharacterMove(url: string, pos: { x: number; y: number }) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, x: pos.x, y: pos.y } : c)));
  }

  function handleCharacterRotate(url: string, rotationY: number) {
    setCharacters((prev) => prev.map((c) => (c.url === url ? { ...c, rotationY } : c)));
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
  function handlePlaceOnObject(url: string) {
    stageRef.current?.placeOnObjectBelow(url);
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
  function handleCamerasListChanged(cameras: { id: string; name: string }[]) {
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
  // ở trên nhưng gọi setPathTransform (không cần id, path dùng chung 1 selection duy nhất tại 1 thời điểm).
  function setPathPositionX(v: number) {
    stageRef.current?.setPathTransform({ positionX: v });
  }
  function setPathPositionY(v: number) {
    stageRef.current?.setPathTransform({ positionY: v });
  }
  function setPathPositionZ(v: number) {
    stageRef.current?.setPathTransform({ positionZ: v });
  }
  function setPathRotationXDeg(v: number) {
    stageRef.current?.setPathTransform({ rotationXDeg: v });
  }
  function setPathRotationYDeg(v: number) {
    stageRef.current?.setPathTransform({ rotationYDeg: v });
  }
  function setPathRotationZDeg(v: number) {
    stageRef.current?.setPathTransform({ rotationZDeg: v });
  }
  function setPathScaleX(v: number) {
    stageRef.current?.setPathTransform({ scaleX: v });
  }
  function setPathScaleY(v: number) {
    stageRef.current?.setPathTransform({ scaleY: v });
  }
  function setPathScaleZ(v: number) {
    stageRef.current?.setPathTransform({ scaleZ: v });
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

  // SỬA (cùng lý do trên) — LocationPositionStage3D báo ngược mỗi khi khách chọn/bỏ chọn 1 nhân vật, để
  // hiện đúng panel thông số bên phải (xem characterPanelBody). Khi bỏ chọn (url=null), xoá luôn
  // selectedTransform để panel không giữ số cũ của nhân vật vừa bỏ chọn.
  function handleCharacterSelect(url: string | null) {
    selectedCharacterUrlRef.current = url;
    setSelectedCharacterUrl(url);
    if (!url) setSelectedTransform(null);
    setCharPanelTab("properties");
    setRenamingChar(false);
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
  function setPositionX(worldX: number) {
    if (!selectedChar) return;
    handleCharacterMove(selectedChar.url, { x: Math.min(1, Math.max(0, worldX / 5 + 0.5)), y: selectedChar.y });
  }
  function setPositionZ(worldZ: number) {
    if (!selectedChar) return;
    handleCharacterMove(selectedChar.url, { x: selectedChar.x, y: worldZToNormalizedY(worldZ) });
  }
  function setPositionY(worldY: number) {
    if (!selectedChar) return;
    handleCharacterElevate(selectedChar.url, worldY);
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

  function handleExport() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setExporting(true);
    try {
      const dataUrl = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = "3d-builder-export.png";
      a.click();
    } finally {
      setExporting(false);
    }
  }

  // SỬA (phản hồi thật user: "tạo Props") — tách phần "lưới preset + danh sách đã đặt trong cảnh" thành
  // 1 hàm dùng chung, vì tab "Props" cần layout Y HỆT tab "Characters" (chỉ khác tiêu đề + danh sách
  // preset) — characters/props cùng sống chung 1 mảng `characters` state (xem addCharacter/PROP_PRESETS),
  // nên danh sách "Đã đặt trong cảnh" tự động gộp cả người lẫn đồ vật, không cần tách riêng.
  function renderAddItemsPanel(heading: string, addLabel: string, presets: CharacterPreset[]) {
    return (
      <>
        <h2 className="mb-3 text-sm font-semibold text-zinc-200">{heading}</h2>
        <p className="mb-2 text-xs text-zinc-500">{addLabel}</p>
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

  // Nội dung panel trái (Characters/Props/...) — tách riêng để dùng chung cho cả cột cố định desktop LẪN
  // ngăn kéo toàn màn hình trên di động, không viết 2 lần.
  const leftPanelBody =
    activeTab === "characters" ? (
      renderAddItemsPanel("Characters", "Add Characters", allCharacterPresets)
    ) : activeTab === "props" ? (
      renderAddItemsPanel("Props", "Add Props", PROP_PRESETS)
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
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={backgroundUrl} alt="" className="h-28 w-full rounded-lg border border-zinc-800 object-cover" />
            <label className="block cursor-pointer rounded-lg border border-zinc-700 px-3 py-1.5 text-center text-xs text-zinc-300 hover:border-fuchsia-500">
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
        ) : (
          <label className="block cursor-pointer rounded-lg border border-dashed border-zinc-700 px-3 py-2 text-center text-xs text-zinc-400 hover:border-fuchsia-500 hover:text-zinc-200">
            Chưa có ảnh bối cảnh — bấm để thêm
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
        <button
          type="button"
          onClick={() => setLightModalOpen(true)}
          className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-left text-xs text-zinc-300 hover:border-fuchsia-500"
        >
          {lightSettings && lightSettings.length > 0 ? `${lightSettings.length} nguồn sáng đã chỉnh` : "Mặc định — bấm để chỉnh"}
        </button>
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
          <button type="button" onClick={startRenameChar} className="shrink-0 text-zinc-400 hover:text-zinc-100" title="Đổi tên">
            ✎
          </button>
        )}
      </div>

      <div className="mb-4 flex gap-4 border-b border-zinc-800 text-xs">
        <button
          type="button"
          onClick={() => setCharPanelTab("properties")}
          className={`-mb-px border-b-2 px-0.5 pb-2 font-medium ${
            charPanelTab === "properties" ? "border-fuchsia-500 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300"
          }`}
        >
          Properties
        </button>
        <button
          type="button"
          onClick={() => setCharPanelTab("pose")}
          className={`-mb-px border-b-2 px-0.5 pb-2 font-medium ${
            charPanelTab === "pose" ? "border-fuchsia-500 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300"
          }`}
        >
          Pose
        </button>
      </div>

      {charPanelTab === "pose" ? (
        <div className="flex h-40 flex-col items-center justify-center gap-1 text-center text-zinc-500">
          <p className="text-sm">Sắp ra mắt</p>
          <p className="text-xs">Thư viện tư thế đang được xây dựng.</p>
        </div>
      ) : (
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

          {/* SỬA (phản hồi thật user, gửi ảnh mẫu panel đồ vật: "Place on object"/"Place on ground"/
              "Delete prop" — chỉ hiện cho ĐỒ VẬT (rawScale=true, xem PROP_PRESETS), không hiện cho nhân
              vật người — đặt-lên-vật-khác/đặt-xuống-sàn hợp lý cho đồ vật (ghế lên bàn, đèn lên tủ...) hơn
              hẳn cho người, và "Delete prop" theo đúng tên chỉ nói về đồ vật. */}
          {selectedChar.rawScale && (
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
              <button
                type="button"
                onClick={() => removeCharacter(selectedChar.url)}
                className="w-full rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300 hover:bg-red-950/70"
              >
                Delete prop
              </button>
            </div>
          )}
        </>
      )}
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
  const pathPanelBody = pathSelected ? (
    <>
      <div className="mb-4 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-zinc-100">Path 1</span>
        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400">Path</span>
      </div>

      <section className="mb-5">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Apply to</h3>
        <p className="mb-1 text-[11px] text-zinc-500">Select target</p>
        <select
          value={pathTargetUrl ?? ""}
          onChange={(e) => stageRef.current?.setPathTarget(e.target.value || null)}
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
          onClick={() => stageRef.current?.enterPathTargetPickMode()}
          className="w-full rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-200 hover:border-fuchsia-500"
        >
          Select from viewport
        </button>
      </section>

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
        )}
      </section>
    </>
  ) : null;

  return (
    <div className="flex h-screen flex-col bg-black text-zinc-100">
      {/* Thanh trên cùng */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-zinc-800 px-4">
        <Link href="/video-tu-y-tuong" className="text-zinc-400 hover:text-zinc-100" title="Quay lại">
          ←
        </Link>
        <span className="text-sm font-semibold">3D Builder</span>
        <span className="hidden text-xs text-zinc-500 sm:inline">· Untitled</span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={handleExport}
          disabled={!backgroundUrl && characters.length === 0}
          className="rounded-lg border-2 border-fuchsia-500 bg-fuchsia-500/20 px-4 py-1.5 text-sm font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {exporting ? "Đang xuất..." : "⬇ Export"}
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Cột trái — icon rail + panel theo tab. ẨN HẲN dưới md (768px, xem ghi chú mobileDrawer phía
            trên) — trên di động dùng thanh tab ngang + ngăn kéo toàn màn hình ở cuối file thay thế. */}
        <div className="relative hidden shrink-0 border-r border-zinc-800 md:flex">
          <nav className="flex w-20 flex-col items-center gap-1 border-r border-zinc-800 py-3">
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

          <div className={`overflow-y-auto p-4 ${leftPanelCollapsed ? "hidden w-0 p-0" : "w-72"}`}>{leftPanelBody}</div>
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
            characterHeightUnits={1.0}
            onCharacterMove={handleCharacterMove}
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
            onCanvasReady={(canvas) => {
              canvasRef.current = canvas;
            }}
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
            onPathSelect={setPathSelected}
            onPathTargetChange={setPathTargetUrl}
            onPathTransformChange={setPathTransform}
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

          {/* Thanh prompt AI dàn cảnh — SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: "cho ô viết
              prompt lên trên khung 3D đi và cho ngắn thôi") — trước đây là 1 <footer> riêng, full-width,
              nằm NGOÀI/dưới khung 3D — giờ chuyển vào NỔI absolute ngay bên trong khung 3D (giống đúng
              bố cục ảnh mẫu: thanh prompt nổi gần đáy khung nhìn, không chiếm hẳn 1 dải full-width), bề
              rộng giới hạn (max-w-xl) + canh giữa, thay vì kéo dài hết chiều ngang như cũ. ẨN trên di
              động (hidden md:flex, giữ nguyên quyết định cũ — ngăn kéo "left"/"right" lo phần đó). */}
          {scenePromptError && (
            <p className="absolute bottom-16 left-1/2 hidden w-full max-w-xl -translate-x-1/2 px-4 text-center text-xs text-red-400 md:block">
              {scenePromptError}
            </p>
          )}
          <div className="absolute bottom-4 left-1/2 hidden w-full max-w-xl -translate-x-1/2 items-center gap-2 px-4 md:flex">
            <label
              className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-zinc-950/90 ${
                scenePromptImageFile ? "border-fuchsia-500 text-fuchsia-400" : "border-zinc-700 text-zinc-400 hover:border-fuchsia-500 hover:text-fuchsia-400"
              }`}
              title={scenePromptImageFile ? scenePromptImageFile.name : "Đính kèm ảnh"}
            >
              🖼
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setScenePromptImageFile(file);
                    setScenePromptError(null);
                  }
                }}
              />
            </label>
            <input
              type="text"
              value={scenePromptText}
              onChange={(e) => setScenePromptText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !scenePromptLoading) handleScenePromptSubmit();
              }}
              placeholder={
                scenePromptImageFile
                  ? `Đã đính kèm "${scenePromptImageFile.name}"...`
                  : backgroundUrl
                    ? "Mô tả cảnh muốn AI tự thêm nhân vật..."
                    : "Đính kèm ảnh rồi mô tả cảnh muốn AI tự dựng..."
              }
              className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950/90 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-fuchsia-500 focus:outline-none"
            />
            <select
              value={scenePromptModel}
              onChange={(e) => setScenePromptModel(e.target.value)}
              title="Chọn model AI"
              className="hidden shrink-0 rounded-lg border border-zinc-700 bg-zinc-950/90 px-2 py-2 text-xs text-zinc-300 focus:border-fuchsia-500 focus:outline-none sm:block"
            >
              {SCENE_PROMPT_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleScenePromptSubmit}
              disabled={scenePromptLoading || (!scenePromptImageFile && !backgroundUrl)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-fuchsia-600 text-white hover:bg-fuchsia-500 disabled:cursor-not-allowed disabled:opacity-40"
              title="Gửi"
            >
              {scenePromptLoading ? "…" : "↑"}
            </button>
          </div>
        </div>

        {/* Cột phải — thông số. ẨN HẲN dưới md, xem ngăn kéo "right" ở cuối file. */}
        <div className="hidden w-80 shrink-0 overflow-y-auto border-l border-zinc-800 p-4 text-sm md:block">
          {cameraPreviewSection}
          {cameraPanelBody ?? characterPanelBody ?? pathPanelBody ?? rightPanelBody}
        </div>
      </div>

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

      {lightModalOpen && (
        <LightSphereModal
          initial={lightSettings}
          onClose={() => setLightModalOpen(false)}
          onApply={(settings) => {
            setLightSettings(settings);
            setLightModalOpen(false);
          }}
        />
      )}
    </div>
  );
}
