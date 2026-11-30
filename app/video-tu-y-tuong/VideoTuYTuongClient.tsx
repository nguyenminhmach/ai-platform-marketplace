"use client";

// Đặt tên NextImage (không phải "Image") -- trùng tên với "Image" dựng sẵn của trình duyệt (new Image()),
// vốn đang dùng ở nhiều chỗ khác trong file này để preload ảnh.
import NextImage from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MINI_APPS } from "@/lib/mock-mini-apps";
import { BalanceBadge } from "@/components/BalanceBadge";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useAuth } from "@/lib/auth-context";
import { MannequinPreviewCard } from "@/components/MannequinPreviewCard";
import { LocationPositionStage3D } from "@/components/LocationPositionStage3D";
import { ReferencePickerModal } from "@/components/reference-elements/ReferencePickerModal";
import type { ReferenceElement } from "@/components/reference-elements/NewElementModal";
import { LightSphereModal, nearestLightQuickPosition, type LightSettings } from "@/components/story-video/LightSphereModal";
import { uploadImageDirect } from "@/lib/upload-direct";

// Trang riêng cho "Video từ ý tưởng" (story-video) — tách ra khỏi app/mini-app/[id]/page.tsx (file
// dùng chung cho mọi mini-app, đã quá lớn) để dễ chỉnh sửa/đọc hơn. Hành vi giữ NGUYÊN y hệt bản gốc
// (cùng API /api/story-video/*, cùng state, cùng JSX) — chỉ bỏ phần dùng chung cho 11 mini-app khác
// (video-gen, outfit-swap, dialogue-video, v.v.) không liên quan tới story-video.
const MINI_APP_ID = "video-tu-y-tuong";

// Kiểu model ảnh/video đọc từ mini_apps.model_config — tách ra module-level (trước đây khai báo bên
// trong component) để page.tsx (Server Component cha, xem app/video-tu-y-tuong/page.tsx) import được,
// dùng chung type khi fetch dữ liệu này NGAY TRÊN SERVER rồi truyền xuống làm initial props — tránh
// hiện chữ "model" placeholder rồi mới "nhảy" sang tên model thật sau khi fetch client-side xong (độ
// trễ round-trip mạng, khách phản ánh thấy bị giật khi trang vừa mở).
export type StoryModel = {
  key: string;
  provider: string;
  label: string;
  provider_cost_vnd: number;
  multi_image?: boolean;
  aspect_ratios?: string[];
  resolution_price_vnd?: Record<string, number>;
  duration_price_vnd?: Record<string, number>;
  model?: string;
};

export type VideoTuYTuongClientProps = {
  initialImageModels: StoryModel[];
  initialVideoModels: StoryModel[];
  initialImageModelKey: string | null;
  initialVideoModelKey: string | null;
  initialResolutionKey: string | null;
  initialDurationKey: string | null;
  initialGenreThumbnails: Record<string, string>;
  initialEnableSpeedSlider: boolean;
};

export default function VideoTuYTuongClient({
  initialImageModels,
  initialVideoModels,
  initialImageModelKey,
  initialVideoModelKey,
  initialResolutionKey,
  initialDurationKey,
  initialGenreThumbnails,
  initialEnableSpeedSlider,
}: VideoTuYTuongClientProps) {
  const app = MINI_APPS.find((item) => item.id === MINI_APP_ID);
  const { user, signOut } = useAuth();
  const router = useRouter();

  const [input, setInput] = useState("");
  // "Lịch sử" riêng của đúng app đang xem — lọc theo miniAppId, không lẫn kết quả app khác (khác với
  // trang /wallet vốn gộp chung lịch sử mọi app cho khách xem tổng quan toàn tài khoản).
  type HistoryItem = { id: number; outputType: string; outputUrl: string; createdAt: string };
  const [appHistory, setAppHistory] = useState<HistoryItem[]>([]);
  function loadAppHistory() {
    if (!user || !app) return;
    fetch(`/api/history?userId=${user.id}&miniAppId=${app.id}`)
      .then((res) => res.json())
      .then((data) => setAppHistory(data.items ?? []))
      .catch(() => {});
  }
  useEffect(loadAppHistory, [user, app?.id]);

  // SỬA (phản hồi thật user: "mọi thao tác phải lưu trong dự án không cần khởi tạo thành công mới lưu"
  // — lưới dự án trước đây đọc generation_history, bảng CHỈ ghi khi job thành công, nên lượt lỗi/đang
  // chạy "biến mất", dù job đó vẫn được gắn đúng project_id lúc submit) — activeProjectId khác null thì
  // đọc THẲNG prompt_image_jobs (đủ pending/processing/done/failed, xem /api/content-projects/[id]/jobs)
  // để lưới dự án hiện ĐÚNG mọi lượt đã thử, kể cả lượt lỗi.
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);
  // kind phân biệt nguồn thật của mỗi mục (bảng khác nhau -- prompt_image_jobs LEGACY vs story_video_jobs
  // MỚI, xem app/api/content-projects/[id]/jobs/route.ts) -- cần để xoá đúng job ở đúng bảng, vì 2 bảng
  // có 2 dãy id riêng (trùng số id hoàn toàn có thể xảy ra, không phải lỗi).
  type ProjectJobItem = {
    id: number;
    kind: "prompt_image" | "story_video";
    prompt: string;
    status: string;
    outputUrl: string | null;
    errorMessage: string | null;
    createdAt: string;
  };
  const [projectJobs, setProjectJobs] = useState<ProjectJobItem[]>([]);
  // SỬA (phản hồi thật user: "bấm Tạo phải lập tức chia lưới + hiện 'đang tạo' ngay trong ô đầu tiên,
  // không phải khung chữ riêng bên dưới") — projectJobs chỉ có dữ liệu THẬT sau khi loadProjectJobs()
  // fetch xong (có độ trễ mạng); trong lúc đó (đặc biệt lần đầu tiên dự án còn 0 job) lưới không có gì
  // để hiện, rơi về thông báo "chưa có nội dung nào" + khung trạng thái tách riêng bên dưới. Thêm 1 ô
  // "lạc quan" (optimistic placeholder, chưa có ID thật) hiện NGAY lúc bấm "Tạo", trước khi server kịp
  // trả lời -- đủ để lưới hiện ra ngay, ô đầu tiên tự mang trạng thái "Đang tạo...".
  const [optimisticPendingTile, setOptimisticPendingTile] = useState(false);
  function loadProjectJobs() {
    if (!activeProjectId) {
      setProjectJobs([]);
      return;
    }
    fetch(`/api/content-projects/${activeProjectId}/jobs`)
      .then((res) => res.json())
      .then((data) => setProjectJobs(data.jobs ?? []))
      .catch(() => {});
  }
  useEffect(loadProjectJobs, [activeProjectId]);
  // Còn job CHƯA XONG trong dự án đang xem -- tự tải lại định kỳ để trạng thái cập nhật mà không cần
  // khách tự bấm lại hay tải trang. story_video_jobs có nhiều trạng thái trung gian hơn hẳn
  // pending/processing cũ (generating_character/character_ready/splitting_story/scenes_ready/
  // generating_images/generating_videos/stitching) -- coi mọi trạng thái KHÁC "done"/"failed" là
  // "chưa xong" thay vì liệt kê cứng từng giá trị.
  useEffect(() => {
    if (!activeProjectId) return;
    if (!projectJobs.some((j) => j.status !== "done" && j.status !== "failed")) return;
    const timer = setTimeout(loadProjectJobs, 3000);
    return () => clearTimeout(timer);
  }, [activeProjectId, projectJobs]);
  async function handleDeleteProjectJob(jobId: number, kind: ProjectJobItem["kind"]) {
    if (!activeProjectId) return;
    setProjectJobs((items) => items.filter((j) => j.id !== jobId));
    await fetch(`/api/content-projects/${activeProjectId}/jobs/${jobId}?kind=${kind}`, { method: "DELETE" }).catch(() => {});
  }

  // Danh sách "Dự án" của khách (gom nội dung đã tạo theo tên riêng) — tải 1 lần khi đăng nhập, cập
  // nhật thêm ngay khi tạo dự án mới (không cần tải lại cả danh sách).
  type ContentProjectItem = { id: number; name: string; isPrivate: boolean; createdAt: string };
  const [contentProjects, setContentProjects] = useState<ContentProjectItem[]>([]);
  useEffect(() => {
    if (!user) return;
    fetch("/api/content-projects")
      .then((res) => res.json())
      .then((data) => setContentProjects(data.projects ?? []))
      .catch(() => {});
  }, [user]);
  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  // SỬA (phản hồi thật user: "các dự án đã tạo chỉ để 1 dự án đang làm hiện thị tại đây thôi còn cho vào
  // mục tất cả các dự án" — sidebar trước liệt kê HẾT mọi dự án gây rối mắt; giờ mặc định chỉ hiện đúng
  // 1 dòng là dự án ĐANG MỞ (activeProjectId), bấm "Tất cả các dự án" mới xổ ra đủ danh sách).
  const [showAllProjectsList, setShowAllProjectsList] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectPrivate, setNewProjectPrivate] = useState(true);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectError, setNewProjectError] = useState<string | null>(null);
  async function handleCreateProject() {
    const trimmedName = newProjectName.trim();
    if (!trimmedName) {
      setNewProjectError("Nhập tên dự án trước đã");
      return;
    }
    // SỬA (phản hồi thật user: "2 dự án chung tên" — 2 dự án khác nhau cùng đặt tên "1" gây lẫn lộn
    // trong sidebar) — chặn trùng tên ngay từ lúc tạo, so sánh không phân biệt hoa/thường + khoảng trắng
    // thừa, để không thể vô tình tạo thêm 1 dự án trùng tên 1 dự án đã có.
    if (contentProjects.some((p) => p.name.trim().toLowerCase() === trimmedName.toLowerCase())) {
      setNewProjectError("Tên dự án này đã có rồi, đặt tên khác giúp em");
      return;
    }
    setCreatingProject(true);
    setNewProjectError(null);
    try {
      const res = await fetch("/api/content-projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newProjectName, isPrivate: newProjectPrivate }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Có lỗi xảy ra");
      setContentProjects((prev) => [data.project, ...prev]);
      setActiveProjectId(data.project.id);
      setShowNewProjectModal(false);
      setNewProjectName("");
      setNewProjectPrivate(true);
    } catch (err) {
      setNewProjectError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setCreatingProject(false);
    }
  }
  // SỬA (phản hồi thật user: menu 3 chấm cạnh tên dự án — chỉ làm đúng 2 mục thật sự cần, "Biên tập"
  // đổi tên + "Xóa bỏ") — openProjectMenuId: dự án nào đang mở menu (null = không mở); editingProjectId:
  // dự án nào đang ở chế độ sửa tên inline (input thay cho tên tĩnh).
  const [openProjectMenuId, setOpenProjectMenuId] = useState<number | null>(null);
  const [editingProjectId, setEditingProjectId] = useState<number | null>(null);
  const [editingProjectName, setEditingProjectName] = useState("");
  function startEditProject(p: ContentProjectItem) {
    setEditingProjectId(p.id);
    setEditingProjectName(p.name);
    setOpenProjectMenuId(null);
  }
  async function handleRenameProject(id: number) {
    const name = editingProjectName.trim();
    setEditingProjectId(null);
    if (!name) return;
    const prev = contentProjects.find((p) => p.id === id)?.name;
    if (prev === name) return;
    // SỬA (phản hồi thật user: "2 dự án chung tên" — cũng chặn trùng tên khi ĐỔI TÊN, không chỉ lúc
    // tạo mới, loại trừ chính dự án đang đổi tên ra khỏi phép so sánh).
    if (contentProjects.some((p) => p.id !== id && p.name.trim().toLowerCase() === name.toLowerCase())) {
      alert("Tên dự án này đã có rồi, đặt tên khác giúp em");
      return;
    }
    setContentProjects((items) => items.map((p) => (p.id === id ? { ...p, name } : p)));
    try {
      const res = await fetch(`/api/content-projects/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error();
    } catch {
      // Lỗi lưu tên mới -- trả lại tên cũ, không âm thầm giữ sai lệch giữa giao diện và DB.
      if (prev) setContentProjects((items) => items.map((p) => (p.id === id ? { ...p, name: prev } : p)));
    }
  }
  // SỬA (phản hồi thật user: lo ngại ảnh/video trong dự án bị xoá cứ tích rác dung lượng Supabase) —
  // confirm() đơn giản chỉ cho 1 lựa chọn, không đủ để phân biệt "chỉ xoá nhãn" (an toàn, giữ nguyên dữ
  // liệu) với "xoá cả nội dung bên trong" (vĩnh viễn, giải phóng dung lượng thật) — dùng modal riêng.
  const [confirmDeleteProject, setConfirmDeleteProject] = useState<ContentProjectItem | null>(null);
  const [deletingProject, setDeletingProject] = useState(false);
  function handleDeleteProject(id: number) {
    setOpenProjectMenuId(null);
    const p = contentProjects.find((x) => x.id === id);
    if (p) setConfirmDeleteProject(p);
  }
  async function confirmDeleteProjectAction(deleteContent: boolean) {
    const p = confirmDeleteProject;
    if (!p) return;
    setDeletingProject(true);
    try {
      await fetch(`/api/content-projects/${p.id}${deleteContent ? "?deleteContent=true" : ""}`, { method: "DELETE" });
      setContentProjects((items) => items.filter((x) => x.id !== p.id));
      if (activeProjectId === p.id) setActiveProjectId(null);
      if (deleteContent) setAppHistory((items) => items.filter(() => activeProjectId !== p.id));
    } catch {
      // best-effort, không chặn đóng modal -- khách vẫn thấy lỗi nếu tải lại trang mà dự án còn đó
    } finally {
      setDeletingProject(false);
      setConfirmDeleteProject(null);
    }
  }
  async function handleDeleteAppHistory(id: number) {
    if (!user) return;
    setAppHistory((items) => items.filter((item) => item.id !== id));
    await fetch(`/api/history/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.id }),
    }).catch(() => {});
  }

  // Chia sẻ kết quả + đánh giá nhanh (👍/👎) — chỉ là tương tác phía client, không lưu server.
  const [shareCopied, setShareCopied] = useState(false);

  async function handleShareResult() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2000);
    } catch {
      setShareCopied(false);
    }
  }

  // "Video từ ý tưởng truyện": 1-3 ảnh nhân vật + mô tả truyện (dùng chung state `input`) + số phân
  // cảnh (2-8) + chọn model ảnh/video từ catalog nhiều nhà cung cấp — AI tự chia cảnh, không cho
  // khách tự viết từng cảnh.
  const STORY_MIN_SCENES = 1;
  const STORY_MAX_SCENES = 8;
  // Đúng cận trên MAX_STORY_CHARACTERS trong lib/story-video.ts (client component không import được
  // file server đó — sharp/child_process — nên khai lại hằng số ở đây).
  const STORY_MAX_CHARACTERS = 4;
  const [numScenes, setNumScenes] = useState(3);
  // "3 cảnh" là giá trị khởi tạo kỹ thuật (để price effect/submit luôn có số hợp lệ), KHÔNG phải lựa
  // chọn thật — chỉ hiện nút nào đó "sáng" sau khi AI đã gợi ý xong hoặc khách tự bấm chọn, tránh
  // khách tưởng nhầm "3 cảnh" là quyết định có sẵn.
  const [sceneCountChosen, setSceneCountChosen] = useState(false);
  // Bước "Tạo kịch bản" — thay thế ô chọn "số cảnh" + gợi ý AI cũ cho ĐÚNG luồng mặc định (1 nhân vật,
  // AI tự vẽ ảnh, không own-images). Agent tự liệt kê hành động + giây riêng từng cái, code nhóm thành
  // cảnh (mặc định 1 hành động = 1 cảnh) — xem lib/story-video.ts: generateStoryScript/planStoryVideoScenes.
  // Field chung cho cả 2 luồng (1 nhân vật / nhiều nhân vật) — "camera_view" chỉ có ở luồng 1 nhân vật,
  // "characters" chỉ có ở luồng nhiều nhân vật (ai xuất hiện trong cảnh); panel xem trước chỉ đọc field
  // chung (description/duration_key) nên dùng chung 1 type, không cần tách 2 state riêng.
  type StoryScriptAction = {
    description: string;
    location: string;
    end_pose: string;
    duration_seconds: number;
    camera_view?: string;
    // Agent (bước "Tạo kịch bản") đã tính sẵn 3 field này y hệt bước chia cảnh chính (xem
    // SceneSplitResult trong lib/story-video.ts) — trước đây type ở đây chưa khai báo nên dữ liệu bị bỏ
    // phí, giờ dùng để hiện preview 3D NGAY sau khi tạo kịch bản, không cần chờ submit job.
    shot_size?: string;
    camera_angle?: string;
    camera_movement?: string;
    light_direction?: string;
    camera_body?: string;
    lens?: string;
    aperture?: string;
    outfit_override?: string;
    face_view?: string;
    dialogue?: string | { speaker: number; line: string } | null;
    characters?: number[];
  };
  type StoryScriptScene = StoryScriptAction & { duration_key: string | null; provider_cost_vnd: number };
  const [storyScriptActions, setStoryScriptActions] = useState<StoryScriptAction[] | null>(null);
  const [storyScriptScenes, setStoryScriptScenes] = useState<StoryScriptScene[] | null>(null);
  const [storyScriptTotalSeconds, setStoryScriptTotalSeconds] = useState<number | null>(null);
  const [storyScriptVideoCreditCost, setStoryScriptVideoCreditCost] = useState<number | null>(null);
  const [storyScriptLoading, setStoryScriptLoading] = useState(false);
  const [storyScriptError, setStoryScriptError] = useState<string | null>(null);
  // Thanh trượt điều chỉnh tốc độ từng hành động — admin bật qua /admin (model_config.enable_speed_slider,
  // mặc định TẮT), đọc cờ này 1 lần lúc tải model. Khi bật: sau "Tạo kịch bản", hiện danh sách HÀNH ĐỘNG
  // GỐC (storyScriptActions, chưa gộp) kèm thanh trượt riêng từng cái thay vì hiện thẳng storyScriptScenes
  // (đã gộp) — khách chỉnh xong bấm "Hoàn thành" mới gọi lại plan-script để gộp/chốt giá lại.
  const [storyEnableSpeedSlider, setStoryEnableSpeedSlider] = useState(initialEnableSpeedSlider);
  const [storySpeedDrafts, setStorySpeedDrafts] = useState<Record<number, number>>({});
  const [storySpeedFinalized, setStorySpeedFinalized] = useState(false);
  const [storySpeedLoading, setStorySpeedLoading] = useState(false);
  const [storyCharacterImages, setStoryCharacterImages] = useState<string[]>([]);
  // Nhân vật #2, #3, #4 (nếu có) — nhân vật #1 vẫn dùng nguyên storyCharacterImages/
  // storySelectedSavedCharacterId ở trên, không đổi gì, để giữ đúng luồng 1-nhân-vật hiện có khi khách
  // không thêm ai — chỉ khi mảng này có phần tử mới coi là job nhiều nhân vật.
  const [storyExtraCharacters, setStoryExtraCharacters] = useState<
    { images: string[]; reuseId: number | null; label: string; itemImages: string[]; inputMode: "photo" | "text"; appearanceDescription: string }[]
  >([]);
  // Tên nhân vật #1 — chỉ cần điền khi có thêm nhân vật khác (job nhiều người), để Agent chia cảnh
  // khớp đúng tên trong Ý tưởng truyện (vd truyện viết "Lan ôm Mai" thì cần đúng tên "Lan" ở đây,
  // không phải để mặc định "Nhân vật 1" — Agent sẽ không biết "Lan" là ai nếu tên không khớp).
  const [storyPrimaryCharacterLabel, setStoryPrimaryCharacterLabel] = useState("");
  // Chế độ "Mô tả bằng chữ" — khách không có ảnh thật, để AI tự vẽ hẳn nhân vật từ mô tả này thay vì
  // tải ảnh. CHỈ áp dụng khi đúng 1 nhân vật (storyExtraCharacters rỗng) — xem
  // buildCharacterSheetTextPrompt() ở lib/story-video.ts.
  const [storyCharacterInputMode, setStoryCharacterInputMode] = useState<"photo" | "text">("photo");
  const [storyCharacterAppearanceDescription, setStoryCharacterAppearanceDescription] = useState("");
  // Ảnh THẬT của 1 địa điểm (sân vườn, nhà, cửa hàng...) — tuỳ chọn, dùng chung cho cả job, để ảnh
  // phân cảnh AI vẽ diễn ra đúng tại khung cảnh thật đó thay vì AI tự bịa bối cảnh.
  const [storyLocationReference, setStoryLocationReference] = useState<string | null>(null);
  // Vị trí đứng chính xác trong ảnh Bối cảnh (mask trắng/đen do khách khoanh vùng) — tuỳ chọn, chỉ có
  // tác dụng khi model ảnh đang chọn là GPT Image 2 Edit (model duy nhất hỗ trợ mask_url thật sự, xem
  // buildImageRequestBody trong lib/story-video.ts). storyLocationMaskRect là vùng khách đang
  // chọn/đã chọn (toạ độ chuẩn hoá 0..1 theo ảnh gốc); storyLocationReferenceMaskUrl là ảnh mask
  // đen/trắng đã sinh ra từ vùng đó (data URL trước khi upload, URL thật sau khi khôi phục job cũ).
  const [storyLocationReferenceMaskUrl, setStoryLocationReferenceMaskUrl] = useState<string | null>(null);
  const [storyLocationMaskRect, setStoryLocationMaskRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [storyLocationMaskEditorOpen, setStoryLocationMaskEditorOpen] = useState(false);
  const [storyLocationImageNaturalSize, setStoryLocationImageNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const storyLocationMaskDragStartRef = useRef<{ x: number; y: number } | null>(null);
  // NHIỀU nhân vật, NHIỀU vị trí trong CÙNG 1 ảnh Bối cảnh — mỗi phần tử gán 1 vùng cho đúng 1 nhân
  // vật (characterPosition khớp story_video_job_characters.position). storyLocationReferenceMaskUrl
  // vẫn là ẢNH MASK DUY NHẤT (gộp mọi vùng trắng lại) — mảng này chỉ để biết vùng nào của ai, dùng
  // sinh mask tổng hợp + gửi lên server viết chỉ dẫn văn bản (xem lib/story-video.ts:
  // describeMaskZonePosition). Chỉ có ý nghĩa khi có từ 2 nhân vật trở lên (storyExtraCharacters.length>0).
  const [storyLocationMaskAssignments, setStoryLocationMaskAssignments] = useState<
    { characterPosition: number; rect: { x: number; y: number; w: number; h: number } }[]
  >([]);
  const [storyLocationMaskActiveCharacter, setStoryLocationMaskActiveCharacter] = useState<number>(0);
  const STORY_MASK_ZONE_COLORS = ["#10b981", "#0ea5e9", "#f59e0b", "#d946ef"]; // emerald/sky/amber/fuchsia, theo đúng thứ tự position 0..3
  // Ngưỡng tối thiểu (theo % kích thước ảnh) để 1 vùng khoanh được coi là "đã chọn" — chặn trường hợp
  // khách bấm nhầm 1 điểm (gần như 0x0) rồi tưởng đã chọn xong. SỬA (phản hồi thật của khách): ngưỡng
  // cũ 0.02 (2%) không có dòng giải thích nào khi bị chặn — khách kéo vùng hơi nhỏ (vd nhân vật đứng xa,
  // vùng nhỏ hợp lý) thấy nút "Lưu vị trí" mờ đi mà không hiểu vì sao. Hạ ngưỡng xuống 0.008 (0.8%) cho
  // đỡ ngặt, ĐỒNG THỜI hiện rõ dòng cảnh báo ngay dưới nút khi vùng chưa đủ lớn (xem bên dưới).
  const STORY_MASK_MIN_FRACTION = 0.008;
  // Ảnh THẬT của tối đa MAX_ITEM_REFERENCES vật phẩm riêng của nhân vật #1 (đôi giày, túi xách, đồng
  // hồ...) — tuỳ chọn, mỗi nhân vật (kể cả nhân vật #2+ trong storyExtraCharacters) có ô riêng, không
  // dùng chung cho cả job như địa điểm — xem chú thích itemReferenceUrls trong lib/story-video.ts.
  const STORY_MAX_ITEM_REFERENCES = 3;
  const [storyPrimaryItemReferences, setStoryPrimaryItemReferences] = useState<string[]>([]);
  // Khách chủ động chọn bỏ qua bước tạo Character (AI vẽ sheet nhiều góc) — dùng thẳng ảnh đầu tiên đã
  // tải làm tham chiếu duy nhất, tiết kiệm ~18 credit nhưng các cảnh cần góc khác (quay lưng, nghiêng)
  // dễ kém đồng nhất hơn vì chỉ có đúng 1 góc ảnh để AI tham chiếu, không phải sheet đủ 6 góc.
  const [storySkipCharacterCreation, setStorySkipCharacterCreation] = useState(false);
  // StoryModel giờ khai báo ở module-level (export) để page.tsx (Server Component cha) dùng chung khi
  // fetch model server-side — xem comment đầu file.
  const [storyImageModels, setStoryImageModels] = useState<StoryModel[]>(initialImageModels);
  const [storyVideoModels, setStoryVideoModels] = useState<StoryModel[]>(initialVideoModels);
  const [storyImageModelKey, setStoryImageModelKey] = useState<string | null>(initialImageModelKey);
  const [storyVideoModelKey, setStoryVideoModelKey] = useState<string | null>(initialVideoModelKey);
  // Khách đã có sẵn ảnh cho từng phân cảnh (thay vì để AI tạo) — tải thẳng vào đây, bỏ qua hoàn toàn
  // bước Character + AI tạo ảnh phân cảnh. Agent chỉ đọc ảnh + gợi ý (tuỳ chọn) + Ý tưởng truyện để tự
  // viết prompt chuyển động khi tạo video, không tốn credit ảnh. Tải kiểu động (bấm "+ Tải ảnh" thêm
  // dần từng ảnh, giống hệt "Ảnh nhân vật") — số phân cảnh = số ảnh đã tải, tối đa STORY_MAX_SCENES.
  const [storyUseOwnSceneImages, setStoryUseOwnSceneImages] = useState(false);
  const [storySceneImages, setStorySceneImages] = useState<string[]>([]);
  const [storySceneHints, setStorySceneHints] = useState<string[]>([]);
  // "Cấu hình media" — tỉ lệ khung hình (luôn có), độ phân giải/thời lượng chỉ hiện khi model đang
  // chọn có bảng giá riêng cho trục đó (không hiện dropdown giả cho model không hỗ trợ).
  // SỬA (phản hồi thật user: "đổi tất cả ảnh này sang 16:9 và tạo ô ứng dụng cho phù hợp" — mặc định
  // đổi từ 9:16 sang 16:9, đồng thời lưới ảnh dự án (xem gridColsForAspectRatio) co giãn số cột theo
  // đúng tỉ lệ này để ô khớp ảnh thật, không bị cắt mặt/chân nữa).
  const [storyAspectRatio, setStoryAspectRatio] = useState("16:9");
  const [storyResolutionKey, setStoryResolutionKey] = useState<string | null>(initialResolutionKey);
  const [storyDurationKey, setStoryDurationKey] = useState<string | null>(initialDurationKey);
  // Chuyển động liên tục giữa các cảnh (Kling O1 FLFV) — chỉ có ý nghĩa khi model video đang chọn hỗ
  // trợ ảnh đầu/cuối (key "kling-o1-flfv"), ẩn checkbox khi chọn model khác. Bật thì mỗi cảnh có thêm
  // 1 ảnh cuối, nối chuỗi ảnh cuối cảnh trước = ảnh đầu cảnh sau — "Tạo lại" từng cảnh dùng route riêng
  // /api/story-video/regenerate-continuous-scene (theo "position", không phải sceneId thẳng).
  const [storyContinuousMotion, setStoryContinuousMotion] = useState(false);
  // Frame-chaining ("dẫn trạng thái qua khung hình thật") — cơ chế nối cảnh KHÁC hẳn continuous motion:
  // dùng khung hình THẬT trích từ video vừa render (không phải ảnh AI tự đoán trước), nên chạy được với
  // MỌI model video thường (không cần loại FLFV riêng). Loại trừ lẫn nhau với continuous motion — v1
  // chỉ hỗ trợ luồng 1 nhân vật, chạy TUẦN TỰ từng cảnh nên chậm hơn nhiều so với luồng song song mặc định.
  const [storyFrameChainMode, setStoryFrameChainMode] = useState(false);
  // Bước "Tạo kịch bản" (xem lib/story-video.ts: planStoryVideoScenes/planStoryVideoScenesMulti) — hỗ
  // trợ CẢ luồng 1 nhân vật lẫn nhiều nhân vật (generateStoryScript/generateStoryScriptMulti), dùng
  // được cả khi bật frame-chain (chỉ luồng 1 nhân vật có checkbox này). KHÔNG hỗ trợ own-images (không
  // cần), chuyển động liên tục (cần thêm field end_description riêng mà bước kịch bản chưa tạo ra).
  const storyUsesScriptFlow = !storyUseOwnSceneImages && !storyContinuousMotion;
  // "Model chat" — LLM thực thi bước chia cảnh (tách biệt với "Agent" = persona/hướng dẫn) — đúng 2
  // lựa chọn admin đang dùng cho app tự tạo dạng text (xem MODEL_OPTIONS trong app/admin/page.tsx).
  const STORY_MODEL_CHAT_OPTIONS = [
    { value: "google/gemini-3-flash-preview", label: "Gemini Flash" },
    { value: "anthropic/claude-sonnet-4.6", label: "Claude Sonnet" },
    { value: "openai/gpt-5.1", label: "GPT-5.1" },
  ];
  const [storyModelChatKey, setStoryModelChatKey] = useState(STORY_MODEL_CHAT_OPTIONS[0].value);
  // Thể loại — chỉ là 1 khoá tra bảng (xem GENRE_STYLE_GUIDES trong lib/story-video.ts), nối thêm 1
  // đoạn hướng dẫn phong cách cố định vào system prompt Agent chia cảnh, không phải AI tự "hiểu" thể
  // loại. "default" = không chọn gì, không nối thêm.
  // emoji/gradient chỉ dùng làm ảnh thẻ MẶC ĐỊNH khi admin chưa tải ảnh thật cho thể loại đó (xem
  // storyGenreThumbnails) — /admin có ô tải ảnh thẻ riêng cho từng thể loại.
  const STORY_GENRE_OPTIONS = [
    { value: "default", label: "Mặc định", emoji: "🎬", gradient: "from-zinc-500 to-zinc-700" },
    { value: "romance", label: "Tình cảm", emoji: "❤️", gradient: "from-rose-500 to-pink-700" },
    { value: "comedy", label: "Hài hước", emoji: "😂", gradient: "from-amber-400 to-orange-600" },
    { value: "horror", label: "Kinh dị", emoji: "👻", gradient: "from-purple-900 to-black" },
    { value: "scifi", label: "Khoa học viễn tưởng", emoji: "🚀", gradient: "from-cyan-500 to-blue-800" },
    { value: "slice_of_life", label: "Đời thường", emoji: "🍃", gradient: "from-emerald-500 to-teal-700" },
    { value: "mystery", label: "Bí ẩn", emoji: "🕵️", gradient: "from-indigo-700 to-slate-900" },
  ];
  const [storyGenreKey, setStoryGenreKey] = useState(STORY_GENRE_OPTIONS[0].value);
  const [storyGenreThumbnails, setStoryGenreThumbnails] = useState<Record<string, string>>(initialGenreThumbnails);
  const [storyImageCost, setStoryImageCost] = useState<number | null>(null);
  const [storyVideoCost, setStoryVideoCost] = useState<number | null>(null);
  const [storyCharacterCost, setStoryCharacterCost] = useState<number | null>(null);
  // Bước "Tạo Character" — ảnh sheet nhiều góc dùng làm tham chiếu chung cho mọi phân cảnh (thay vì
  // ảnh gốc lộn xộn). Job dừng ở "character_ready" chờ khách duyệt trước khi tốn credit chia cảnh.
  const [storyCharacterSheetUrl, setStoryCharacterSheetUrl] = useState<string | null>(null);
  const [storyCharacterSource, setStoryCharacterSource] = useState<string | null>(null);
  const [storyRegeneratingCharacter, setStoryRegeneratingCharacter] = useState(false);
  // Job nhiều nhân vật — mảng N Character (song song với storyCharacterSheetUrl vốn chỉ dùng cho job 1
  // nhân vật). null/rỗng = job này không phải nhiều nhân vật.
  const [storyJobCharacters, setStoryJobCharacters] = useState<
    { position: number; label: string | null; sheetUrl: string | null; ready: boolean }[] | null
  >(null);
  const [storyRegeneratingJobCharacterPosition, setStoryRegeneratingJobCharacterPosition] = useState<number | null>(null);
  const [storyContinuingScenes, setStoryContinuingScenes] = useState(false);
  // Preview bố cục MIỄN PHÍ (luồng 1 nhân vật) — job dừng ở status "scenes_ready" sau khi chia cảnh
  // xong, TRƯỚC khi tốn credit tạo ảnh thật. scenePreviews có mô tả + lựa chọn camera Agent vừa chọn
  // cho từng cảnh (chưa có ảnh); characterAngleUrls dùng để ghép ảnh phác thảo (không gọi AI, không
  // tốn credit) — xem renderScenePreviewComposite().
  const [storyScenePreviews, setStoryScenePreviews] = useState<
    | {
        id: number;
        position: number;
        sceneDescription: string | null;
        cameraView: string | null;
        shotSize: string | null;
        cameraAngle: string | null;
        cameraMovement: string | null;
        lightDirection: string | null;
        cameraBody: string | null;
        lens: string | null;
        aperture: string | null;
        location: string | null;
      }[]
    | null
  >(null);
  // Modal chọn ánh sáng/máy quay kiểu Higgsfield Cinema Studio (bấm 1 chip gọn -> mở modal giữa màn
  // hình chứa lưới preset) — 1 state DÙNG CHUNG cho mọi thẻ cảnh (cả 2 khối script-stage/scenes_ready),
  // thay vì mở modal riêng từng thẻ, để tránh nhiều modal chồng nhau khi có nhiều cảnh.
  const [activePresetModal, setActivePresetModal] = useState<{
    stage: "script" | "preview";
    key: number; // script: index trong storyScriptScenes; preview: scene.id
    type: "light" | "gear";
  } | null>(null);
  const [storyCharacterAngleUrlsForPreview, setStoryCharacterAngleUrlsForPreview] = useState<Record<string, string> | null>(null);
  const [storyContinuingImages, setStoryContinuingImages] = useState(false);
  const [storySavingCharacter, setStorySavingCharacter] = useState(false);
  const [storySavedCharacterMsg, setStorySavedCharacterMsg] = useState<string | null>(null);
  // Thư viện Character đã lưu — chọn 1 cái thay vì tải ảnh mới, bỏ qua hẳn bước tạo Character (chắc
  // chắn 100% vì chính hệ thống đã tạo ra trước đó, không cần AI phân loại lại).
  type SavedCharacter = { id: number; imageUrl: string; label: string | null };
  const [storySavedCharacters, setStorySavedCharacters] = useState<SavedCharacter[]>([]);
  const [storySelectedSavedCharacterId, setStorySelectedSavedCharacterId] = useState<number | null>(null);
  // "Kiểm tra ảnh" — cho khách tự xem trước AI sẽ nhận ảnh đầu tiên là sheet nhiều góc (bỏ qua tạo mới)
  // hay ảnh thường (sẽ tốn credit tạo Character), không cần chạy hết cả job mới biết.
  const [storyCheckingImage, setStoryCheckingImage] = useState(false);
  const [storyImageCheckResult, setStoryImageCheckResult] = useState<"sheet" | "photo" | null>(null);
  // "Tự động tạo video luôn" (gộp 1 lượt, giống Genful bấm mũi tên ▾) — mặc định TẮT: chỉ chạy chia
  // cảnh + tạo ảnh trước, dừng lại cho khách xem, ưng mới bấm "Tạo video" (đỡ tốn credit video oan
  // nếu ảnh ra không đúng ý).
  const [storyAutoVideo, setStoryAutoVideo] = useState(false);
  // "AI gợi ý số cảnh" — đếm hộ số hành động/thay đổi tư thế lớn trong truyện, tự chọn nút số cảnh
  // tương ứng (khách vẫn tự bấm đổi lại được). Tránh bắt khách tự đếm hành động trong truyện.
  const [suggestingScenes, setSuggestingScenes] = useState(false);
  const [sceneSuggestError, setSceneSuggestError] = useState<string | null>(null);
  // Chỉ gọi API, KHÔNG đụng state — trả thẳng số cảnh (hoặc null nếu lỗi) để nơi gọi dùng NGAY trong
  // cùng 1 lượt submit, tránh race condition: setNumScenes() là bất đồng bộ (chờ re-render mới thấy),
  // nếu handleRunStoryVideo chỉ đọc biến numScenes hiện tại thì có thể đọc trúng giá trị CŨ nếu khách
  // bấm "Tạo ảnh phân cảnh" ngay sau khi rời ô nhập, trước khi lượt gợi ý (chạy nền, mất vài giây) kịp
  // xong.
  async function fetchSuggestedSceneCount(): Promise<number | null> {
    try {
      const res = await fetch("/api/story-video/suggest-scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storyDescription: input.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSceneSuggestError(data.error ?? "Không gợi ý được");
        return null;
      }
      return data.numScenes as number;
    } catch {
      setSceneSuggestError("Không kết nối được tới server");
      return null;
    }
  }
  async function handleSuggestSceneCount() {
    if (!input.trim()) {
      setSceneSuggestError("Nhập truyện trước đã");
      return;
    }
    setSuggestingScenes(true);
    setSceneSuggestError(null);
    try {
      const n = await fetchSuggestedSceneCount();
      if (n !== null) {
        setNumScenes(n);
        setSceneCountChosen(true);
      }
    } finally {
      setSuggestingScenes(false);
    }
  }
  // Bước "Tạo kịch bản" — CHỈ dùng cho luồng mặc định (1 nhân vật, AI tự vẽ ảnh, không own-images).
  async function handleCreateScript() {
    if (!input.trim()) {
      setStoryScriptError("Nhập truyện trước đã");
      return;
    }
    if (!storyVideoModelKey) {
      setStoryScriptError("Chưa chọn model video");
      return;
    }
    setStoryScriptLoading(true);
    setStoryScriptError(null);
    try {
      // Nhiều nhân vật -> gửi kèm tên từng người (fallback "Nhân vật N" nếu bỏ trống, khớp đúng cách
      // backend tự đặt tên khi tạo Character) để route chuyển sang generateStoryScriptMulti.
      const hasMultipleCharacters = storyExtraCharacters.length > 0;
      const characterLabels = hasMultipleCharacters
        ? [storyPrimaryCharacterLabel.trim() || "Nhân vật 1", ...storyExtraCharacters.map((c, i) => c.label.trim() || `Nhân vật ${i + 2}`)]
        : undefined;
      const res = await fetch("/api/story-video/plan-script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyDescription: input.trim(),
          miniAppId: app!.id,
          videoModelKey: storyVideoModelKey,
          modelChatKey: storyModelChatKey,
          characterLabels,
          characterLabel: hasMultipleCharacters ? undefined : storyPrimaryCharacterLabel.trim() || "Nhân vật 1",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryScriptError(data.error ?? "Không tạo được kịch bản");
        return;
      }
      setStoryScriptActions(data.actions);
      setStoryScriptScenes(data.scenes);
      setStoryScriptTotalSeconds(data.totalNaturalSeconds ?? null);
      setStoryScriptVideoCreditCost(data.videoCreditCost ?? null);
      setNumScenes(data.scenes.length);
      setSceneCountChosen(true);
      setStorySpeedDrafts({});
      // Còn thanh trượt chờ chỉnh (nếu tính năng đang bật) — chưa coi là xong ngay, khách phải bấm
      // "Hoàn thành" mới hiện đúng danh sách cảnh/giá cuối (xem khối render bên dưới).
      setStorySpeedFinalized(false);
    } catch {
      setStoryScriptError("Không kết nối được tới server");
    } finally {
      setStoryScriptLoading(false);
    }
  }
  // Bước "Hoàn thành chỉnh tốc độ" (chỉ chạy khi storyEnableSpeedSlider bật) — gửi lại ĐÚNG mảng hành
  // động Agent đã liệt kê (storyScriptActions), chỉ thay duration_seconds theo thanh trượt khách vừa
  // kéo, KHÔNG gọi lại Agent (route tự nhận diện qua field actions/actionsMulti, xem plan-script/route.ts).
  async function handleFinalizeSpeed() {
    if (!storyScriptActions) return;
    setStorySpeedLoading(true);
    setStoryScriptError(null);
    try {
      const hasMultipleCharacters = storyExtraCharacters.length > 0;
      const adjustedActions = storyScriptActions.map((a, i) => ({
        ...a,
        duration_seconds: storySpeedDrafts[i] ?? a.duration_seconds,
      }));
      const characterLabels = hasMultipleCharacters
        ? [storyPrimaryCharacterLabel.trim() || "Nhân vật 1", ...storyExtraCharacters.map((c, i) => c.label.trim() || `Nhân vật ${i + 2}`)]
        : undefined;
      const res = await fetch("/api/story-video/plan-script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storyDescription: input.trim(),
          miniAppId: app!.id,
          videoModelKey: storyVideoModelKey,
          modelChatKey: storyModelChatKey,
          characterLabels,
          actions: hasMultipleCharacters ? undefined : adjustedActions,
          actionsMulti: hasMultipleCharacters ? adjustedActions : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryScriptError(data.error ?? "Không tính lại được cảnh/giá");
        return;
      }
      setStoryScriptActions(data.actions);
      setStoryScriptScenes(data.scenes);
      setStoryScriptTotalSeconds(data.totalNaturalSeconds ?? null);
      setStoryScriptVideoCreditCost(data.videoCreditCost ?? null);
      setNumScenes(data.scenes.length);
      setStorySpeedFinalized(true);
    } catch {
      setStoryScriptError("Không kết nối được tới server");
    } finally {
      setStorySpeedLoading(false);
    }
  }
  // Kịch bản đã tạo gắn với ĐÚNG nội dung truyện + model video lúc bấm — đổi 1 trong 2 thứ đó sau khi
  // đã có kịch bản thì huỷ bản cũ, bắt bấm "Tạo kịch bản" lại, đảm bảo giá hiện luôn khớp thực tế dùng.
  useEffect(() => {
    if (storyScriptActions) {
      setStoryScriptActions(null);
      setStoryScriptScenes(null);
      setStoryScriptTotalSeconds(null);
      setStoryScriptVideoCreditCost(null);
      setStorySpeedDrafts({});
      setStorySpeedFinalized(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, storyVideoModelKey]);
  const [storyRunning, setStoryRunning] = useState(false);
  const [storyContinuing, setStoryContinuing] = useState(false);
  const [storyFinalizingPartial, setStoryFinalizingPartial] = useState(false);
  const [storyCancelling, setStoryCancelling] = useState(false);
  // 2 nút "Tạo ảnh phân cảnh" / "Viết mô tả chuyển động để tạo video" độc lập nhau, nhưng vẫn dùng
  // chung storyRunning để khoá nhau tránh chạy đè job (storyJobId/storyScenes dùng chung 1 chỗ) — cờ
  // này chỉ để nhãn nút hiện đúng "Đang xử lý..." trên nút khách vừa bấm, không hiện nhầm sang nút kia.
  const [storyActiveButton, setStoryActiveButton] = useState<"images" | "video" | null>(null);
  const [storyStatusText, setStoryStatusText] = useState<string | null>(null);
  const [storyStatus, setStoryStatus] = useState<string | null>(null);
  const [storyJobId, setStoryJobId] = useState<number | null>(null);
  const [storyScenes, setStoryScenes] = useState<
    | {
        id: number;
        position: number;
        imageUrl: string | null;
        endImageUrl?: string | null;
        videoUrl: string | null;
        hasDialogue?: boolean;
        motionPrompt?: string;
        identityRetryCount?: number;
      }[]
    | null
  >(null);
  const [storyRegeneratingSceneId, setStoryRegeneratingSceneId] = useState<number | null>(null);
  // Chế độ chuyển động liên tục — "Tạo lại" theo VỊ TRÍ hiển thị trên UI (không phải sceneId trực
  // tiếp), xem regenerateContinuousMotionSceneImage() trong lib/story-video.ts để hiểu vì sao.
  const [storyRegeneratingContinuousPosition, setStoryRegeneratingContinuousPosition] = useState<number | null>(null);
  // 2 nút "Kiểm tra" thủ công (thiếu chi thể / lệch ảnh đầu-cuối) — key theo sceneId, giá trị null =
  // đang chạy, undefined = chưa kiểm tra lần nào, {ok,issue} = kết quả lần gần nhất.
  const [storyAnatomyChecking, setStoryAnatomyChecking] = useState<Record<number, boolean>>({});
  const [storyAnatomyResults, setStoryAnatomyResults] = useState<Record<number, { ok: boolean; issue?: string }>>({});
  const [storyContinuityChecking, setStoryContinuityChecking] = useState<Record<number, boolean>>({});
  const [storyContinuityResults, setStoryContinuityResults] = useState<Record<number, { ok: boolean; issue?: string }>>({});
  const [storyRegeneratingVideoSceneId, setStoryRegeneratingVideoSceneId] = useState<number | null>(null);
  // Sửa câu mô tả chuyển động trước khi tạo lại video 1 cảnh — dùng khi lỗi lặp lại y hệt (vd bị model
  // chặn nội dung), gửi lại đúng câu cũ dễ ra lỗi y hệt, cần chỗ để khách đổi cách diễn đạt.
  const [storyEditingPromptSceneId, setStoryEditingPromptSceneId] = useState<number | null>(null);
  const [storyEditedPrompt, setStoryEditedPrompt] = useState("");
  const [storyResult, setStoryResult] = useState<string | null>(null);
  const [storyError, setStoryError] = useState<string | null>(null);
  const storyPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // SỬA (phản hồi thật user: "khi mình đang tạo mà hủy" bị kẹt) — gốc lỗi: bấm "Hủy" lúc request tạo/
  // tiếp tục job (handlePromptCreate/handleContinueToScenes/handleContinueToImages) CÒN ĐANG CHẠY DỞ
  // (chưa có jobId nên handleCancelStoryVideo chỉ reset được UI phía client, chưa báo hủy lên server
  // được) — vài giây sau request đó mới xong, code cũ VÔ ĐIỀU KIỆN setStoryJobId + pollStoryVideoStatus,
  // tự ý khôi phục lại trạng thái "đang tạo" dù khách đã bấm Hủy, trông như app bị kẹt/không hủy được.
  // Cờ này bật ngay khi bấm Hủy, tắt lại khi khách chủ động bấm 1 hành động tạo/tiếp tục MỚI — những nơi
  // vừa await xong request vừa set jobId/polling đều phải kiểm tra cờ này trước, nếu đã bị hủy thì gọi
  // luôn /api/story-video/cancel cho job vừa tạo (không để job chạy mồ côi phía server) rồi dừng, không
  // khôi phục UI nữa.
  const storyCancelledRef = useRef(false);
  // SỬA (phản hồi thật user: "tách đoạn code tạo ảnh/tạo video cho đúng chức năng từng tab, dùng lại
  // đúng pipeline đã chạy ổn định") — tab "hình ảnh" TRƯỚC ĐÂY gọi hẳn 1 pipeline riêng (lib/prompt-
  // image.ts), yếu hơn hẳn luồng Character/chia cảnh/ảnh phân cảnh đã chứng minh chạy đúng ở tab
  // "video" (lib/story-video.ts) — đây chính là lý do ảnh tab "hình ảnh" sai bối cảnh dù tab "video"
  // ra đúng. Bỏ hẳn pipeline riêng đó cho luồng tạo mới — giờ CẢ 2 TAB dùng chung handlePromptCreate
  // (gọi submitStoryVideoJob), chỉ khác: tab "hình ảnh" ép numScenes=1 và dừng lại ở "images_ready"
  // (không hiện nút "Tạo video"), đánh dấu qua storyQuickImageMode. lib/prompt-image.ts + bảng
  // prompt_image_jobs vẫn giữ nguyên, CHỈ để đọc lại dữ liệu ảnh cũ đã tạo trước khi sửa (gallery "Dự
  // án"), không còn job mới nào ghi vào đó nữa.
  const [storyQuickImageMode, setStoryQuickImageMode] = useState(false);
  const storyCharacterPreviewRef = useRef<HTMLDivElement | null>(null);
  const storyScenesPreviewRef = useRef<HTMLDivElement | null>(null);
  const storyScenePreviewSectionRef = useRef<HTMLDivElement | null>(null);
  const storyResultRef = useRef<HTMLDivElement | null>(null);
  // Khối "Ảnh nhân vật" (điểm neo cuộn về lại khi đóng xem trước) + khối "Xem trước ảnh" dùng chung
  // đúng vị trí/kiểu hiển thị với khối kết quả Character thật (storyCharacterPreviewRef phía dưới) —
  // bấm ảnh nhỏ nào cũng phóng to ở ĐÚNG chỗ đó (không phải phóng to tại chỗ trong khung nhỏ), nên bấm
  // mới cần cuộn hẳn xuống khu vực khác, bấm đóng lại cuộn ngược lên khung "Ảnh nhân vật".
  const storyCharacterCardRef = useRef<HTMLDivElement | null>(null);
  const [storyQuickZoomUrl, setStoryQuickZoomUrl] = useState<string | null>(null);
  const storyQuickZoomRef = useRef<HTMLDivElement | null>(null);

  // Tự động cuộn xuống khi Character/ảnh phân cảnh xong hoặc video hoàn tất — khách không phải cuộn
  // tay để xem kết quả.
  useEffect(() => {
    if (storyStatus === "character_ready") {
      storyCharacterPreviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (storyStatus === "scenes_ready") {
      storyScenePreviewSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (storyStatus === "images_ready") {
      storyScenesPreviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [storyStatus]);

  // Tỉ lệ chiều cao khung hình mà từng shot_size chiếm — dùng để ghép ảnh phác thảo bố cục MIỄN PHÍ
  // (không gọi AI, không tốn credit) từ ảnh Character đã có sẵn. Neo đáy khung hình, giống cách máy
  // ảnh thật lấy khung: cận cảnh chiếm gần hết khung, toàn cảnh chỉ chiếm 1 góc nhỏ.
  const SCENE_PREVIEW_SHOT_SCALE: Record<string, number> = {
    close_up: 0.95,
    medium_close_up: 0.75,
    medium_shot: 0.55,
    full_shot: 0.4,
    wide_shot: 0.22,
    detail_shot: 0.6,
  };
  const SCENE_PREVIEW_CAMERA_VIEW_LABEL: Record<string, string> = {
    front: "Chính diện",
    three_quarter_left: "Chếch trái",
    three_quarter_right: "Chếch phải",
    side: "Nghiêng ngang",
    back: "Sau lưng",
    face: "Cận mặt",
  };
  const SCENE_PREVIEW_SHOT_SIZE_LABEL: Record<string, string> = {
    close_up: "Cận cảnh",
    medium_close_up: "Cận vừa",
    medium_shot: "Trung cảnh",
    full_shot: "Toàn thân",
    wide_shot: "Toàn cảnh rộng",
    detail_shot: "Chi tiết (vật/tay/mắt...)",
  };
  const SCENE_PREVIEW_CAMERA_ANGLE_LABEL: Record<string, string> = {
    eye_level: "Ngang tầm mắt",
    low_angle: "Máy thấp hướng lên",
    high_angle: "Máy cao hướng xuống",
    aerial_shot: "Từ trên cao (chim bay)",
    dutch_angle: "Nghiêng máy",
  };
  const SCENE_PREVIEW_CAMERA_MOVEMENT_LABEL: Record<string, string> = {
    static: "Tĩnh",
    pan: "Lia ngang",
    dolly_in: "Tiến vào",
    dolly_out: "Lùi ra",
    tracking: "Bám theo",
  };
  // Đặt tên theo đúng thuật ngữ điện ảnh (tham khảo bảng Lighting thật của Higgsfield Cinema Studio) —
  // xem LIGHT_DIRECTION_LABELS trong lib/story-video.ts (6 giá trị y hệt).
  const SCENE_PREVIEW_LIGHT_DIRECTION_LABEL: Record<string, string> = {
    front_lighting: "Ánh sáng thẳng",
    back_lighting: "Ngược sáng (Contre jour)",
    silhouette: "Bóng đen (Silhouette)",
    side_lighting: "Sáng chéo (Rembrandt)",
    top_lighting: "Sáng từ trên",
    low_lighting: "Sáng hắt từ dưới",
  };
  const LIGHT_DIRECTION_OPTIONS = ["front_lighting", "back_lighting", "silhouette", "side_lighting", "top_lighting", "low_lighting"];
  // 3 trục thiết bị quay độc lập (xem CAMERA_BODY_LABELS/LENS_LABELS/APERTURE_LABELS trong
  // lib/story-video.ts) — tham khảo bảng "Camera > Setup" thật của Higgsfield Cinema Studio.
  const SCENE_PREVIEW_CAMERA_BODY_LABEL: Record<string, string> = {
    modern: "Hiện đại",
    dv_camcorder: "DV cổ điển",
    film_35mm: "Phim 35mm",
    film_8mm: "Phim 8mm (hoài cổ)",
  };
  const CAMERA_BODY_OPTIONS = ["modern", "dv_camcorder", "film_35mm", "film_8mm"];
  const SCENE_PREVIEW_LENS_LABEL: Record<string, string> = {
    clean_sharp: "Sắc nét hiện đại",
    vintage_anamorphic: "Anamorphic cổ điển",
    warm_vintage: "Ấm áp cổ điển",
    halation_vintage: "Cổ điển (quầng sáng)",
  };
  const LENS_OPTIONS = ["clean_sharp", "vintage_anamorphic", "warm_vintage", "halation_vintage"];
  const SCENE_PREVIEW_APERTURE_LABEL: Record<string, string> = {
    moderate: "Vừa phải (f/4)",
    wide_open: "Xoá phông mạnh (f/1.4)",
    deep_focus: "Nét sâu toàn khung (f/11)",
  };
  const APERTURE_OPTIONS = ["moderate", "wide_open", "deep_focus"];
  // Màu thanh trên cùng theo camera_angle — trùng bảng SCENE_PREVIEW_ANGLE_BAR_COLOR trong
  // components/MannequinPreviewCard.tsx (component đó tự vẽ thanh màu, không đọc bảng này nữa).

  // Vị trí/tỉ lệ (theo %, khớp trực tiếp với khung "aspect-video" 16:9) để đặt mannequin 3D tương tác
  // (MannequinPreviewCard) trong khối xem trước bố cục MIỄN PHÍ — nếu khách đã dùng "Chọn vị trí đứng"
  // thì đặt đúng vùng đã khoanh, không thì neo đáy giữa khung theo tỉ lệ shot_size (cận cảnh chiếm gần
  // hết khung, toàn cảnh chỉ chiếm 1 góc nhỏ) — trước đây tính bằng px trên Canvas 2D (renderScenePreviewComposite,
  // đã bỏ), giờ chỉ cần % vì mannequin tự render sống (WebGL) ngay trong khung, không ghép ảnh tĩnh nữa.
  function computeMannequinBoxStyle(
    shotSize: string | null,
    positionRect?: { x: number; y: number; w: number; h: number } | null
  ): { left: string; top: string; width: string; height: string } {
    const scale = SCENE_PREVIEW_SHOT_SCALE[shotSize ?? ""] ?? 0.5;
    // Tỉ lệ khung người chuẩn (rộng:cao) — mannequin cao gấp ~2.2 lần rộng, xấp xỉ đúng camera setup
    // trong buildMannequin()/MannequinPreviewCard (canvas render theo đúng khung div này).
    const personAspect = 0.42;
    let heightPct: number;
    let leftPct: number;
    let topPct: number;
    if (positionRect) {
      const rectHeightPct = positionRect.h * 100;
      heightPct = Math.max(rectHeightPct, scale * 100 * 0.6);
      const widthPct = heightPct * personAspect * (9 / 16);
      leftPct = positionRect.x * 100 + (positionRect.w * 100 - widthPct) / 2;
      topPct = (positionRect.y + positionRect.h) * 100 - heightPct;
      return { left: `${leftPct}%`, top: `${topPct}%`, width: `${widthPct}%`, height: `${heightPct}%` };
    }
    heightPct = scale * 100;
    const widthPct = heightPct * personAspect * (9 / 16);
    leftPct = (100 - widthPct) / 2;
    topPct = 100 - heightPct;
    return { left: `${leftPct}%`, top: `${topPct}%`, width: `${widthPct}%`, height: `${heightPct}%` };
  }

  // Khách kéo chuột xoay mannequin ở khối "Tạo kịch bản" rồi bấm "Chọn góc này" — ghi đè cameraView vào
  // ĐÚNG action gốc trong storyScriptActions (thứ thật sự gửi lên server khi submit qua preplannedActions)
  // VÀ vào storyScriptScenes[i] (chỉ để hiện nhãn đúng ngay trên UI). Một scene có thể được GỘP từ NHIỀU
  // action gốc (xem PlannedScene.merged_from trong lib/story-video.ts) — chỉ cho ghi đè khi scene đó gộp
  // từ ĐÚNG 1 action (trường hợp phổ biến nhất), tránh ghi nhầm cameraView cho action không liên quan khi
  // bị gộp nhiều action lại thành 1 cảnh.
  function handleScriptCameraViewChange(sceneIndex: number, view: string) {
    setStoryScriptScenes((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      next[sceneIndex] = { ...next[sceneIndex], camera_view: view };
      return next;
    });
    setStoryScriptActions((prev) => {
      if (!prev || !storyScriptScenes) return prev;
      const scene = storyScriptScenes[sceneIndex] as unknown as { merged_from?: StoryScriptAction[] };
      const sourceAction = scene.merged_from && scene.merged_from.length === 1 ? scene.merged_from[0] : null;
      if (!sourceAction) return prev;
      const actionIndex = prev.indexOf(sourceAction);
      if (actionIndex === -1) return prev;
      const next = [...prev];
      next[actionIndex] = { ...next[actionIndex], camera_view: view };
      return next;
    });
  }

  // Khách kéo chuột xoay mannequin ở khối "scenes_ready" (SAU khi đã submit job, scene đã có id thật
  // trong DB) rồi bấm "Chọn góc này" — cập nhật UI ngay (optimistic) + gọi API lưu lại cameraView thật
  // vào đúng hàng story_video_scenes, để lúc bấm "Tạo ảnh" sau đó dùng đúng góc khách vừa chọn thay vì
  // góc Agent chọn lúc chia cảnh.
  async function handleScenePreviewCameraViewChange(sceneId: number, view: string) {
    setStoryScenePreviews((prev) => (prev ? prev.map((s) => (s.id === sceneId ? { ...s, cameraView: view } : s)) : prev));
    try {
      await fetch("/api/story-video/update-scene-camera-view", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId, cameraView: view }),
      });
    } catch {
      // Lưu thất bại thì UI vẫn hiện đúng lựa chọn khách vừa xoay (optimistic) — không chặn thao tác,
      // rủi ro thấp nhất (nếu server không lưu được, ảnh tạo ra vẫn theo góc Agent chọn ban đầu, không
      // sai lệch nghiêm trọng).
    }
  }

  // Mirror đúng handleScriptCameraViewChange nhưng cho light_direction — khách bấm 1 trong 6 nút preset
  // hướng sáng (không kéo-xoay, chỉ dãy nút bấm — xem LIGHT_DIRECTION_OPTIONS).
  function handleScriptLightDirectionChange(sceneIndex: number, lightDirection: string) {
    setStoryScriptScenes((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      next[sceneIndex] = { ...next[sceneIndex], light_direction: lightDirection };
      return next;
    });
    setStoryScriptActions((prev) => {
      if (!prev || !storyScriptScenes) return prev;
      const scene = storyScriptScenes[sceneIndex] as unknown as { merged_from?: StoryScriptAction[] };
      const sourceAction = scene.merged_from && scene.merged_from.length === 1 ? scene.merged_from[0] : null;
      if (!sourceAction) return prev;
      const actionIndex = prev.indexOf(sourceAction);
      if (actionIndex === -1) return prev;
      const next = [...prev];
      next[actionIndex] = { ...next[actionIndex], light_direction: lightDirection };
      return next;
    });
  }

  // Mirror đúng handleScenePreviewCameraViewChange nhưng cho light_direction.
  async function handleScenePreviewLightDirectionChange(sceneId: number, lightDirection: string) {
    setStoryScenePreviews((prev) => (prev ? prev.map((s) => (s.id === sceneId ? { ...s, lightDirection } : s)) : prev));
    try {
      await fetch("/api/story-video/update-scene-light-direction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId, lightDirection }),
      });
    } catch {
      // Xem chú thích ở handleScenePreviewCameraViewChange — cùng lý do, không chặn thao tác.
    }
  }

  // Mirror đúng handleScriptLightDirectionChange nhưng cho 3 trục thiết bị (field nào gọi thì truyền
  // đúng field đó, 2 field còn lại giữ nguyên — xem cách gọi trong JSX, mỗi dãy nút chỉ đổi đúng 1 field).
  function handleScriptCameraGearChange(sceneIndex: number, field: "camera_body" | "lens" | "aperture", value: string) {
    setStoryScriptScenes((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      next[sceneIndex] = { ...next[sceneIndex], [field]: value };
      return next;
    });
    setStoryScriptActions((prev) => {
      if (!prev || !storyScriptScenes) return prev;
      const scene = storyScriptScenes[sceneIndex] as unknown as { merged_from?: StoryScriptAction[] };
      const sourceAction = scene.merged_from && scene.merged_from.length === 1 ? scene.merged_from[0] : null;
      if (!sourceAction) return prev;
      const actionIndex = prev.indexOf(sourceAction);
      if (actionIndex === -1) return prev;
      const next = [...prev];
      next[actionIndex] = { ...next[actionIndex], [field]: value };
      return next;
    });
  }

  // Mirror đúng handleScenePreviewLightDirectionChange nhưng cho 3 trục thiết bị — gọi chung 1 API
  // (update-scene-camera-gear) nhận field nào đổi thì gửi đúng field đó (xem updateSceneCameraGear).
  async function handleScenePreviewCameraGearChange(sceneId: number, field: "cameraBody" | "lens" | "aperture", value: string) {
    setStoryScenePreviews((prev) => (prev ? prev.map((s) => (s.id === sceneId ? { ...s, [field]: value } : s)) : prev));
    try {
      await fetch("/api/story-video/update-scene-camera-gear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId, [field]: value }),
      });
    } catch {
      // Xem chú thích ở handleScenePreviewCameraViewChange — cùng lý do, không chặn thao tác.
    }
  }

  useEffect(() => {
    if (storyResult) {
      storyResultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [storyResult]);

  // Ảnh phân cảnh (dù AI tự vẽ hay khách tự tải) luôn đổ về chung 1 khung "Ảnh phân cảnh" — đồng bộ
  // ảnh đã tạo xong từ job đang chạy vào storySceneImages để khung đó luôn có đủ nút xoá/tải thêm/zoom,
  // không bị chuyển sang chế độ chỉ xem sau khi chạy xong.
  useEffect(() => {
    if (!storyScenes) return;
    const urls = storyScenes.map((s) => s.imageUrl).filter((u): u is string => !!u);
    if (urls.length > 0) setStorySceneImages(urls);
  }, [storyScenes]);

  // Thư viện Character đã lưu — tải khi vào app + sau khi lưu 1 Character mới.
  function loadSavedStoryCharacters(userId: string) {
    fetch(`/api/story-video/characters?userId=${userId}`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.characters)) setStorySavedCharacters(data.characters);
      })
      .catch(() => {});
  }
  useEffect(() => {
    if (!user) return;
    loadSavedStoryCharacters(user.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  async function handleDeleteSavedCharacter(characterId: number) {
    if (!user) return;
    setStorySavedCharacters((prev) => prev.filter((c) => c.id !== characterId));
    if (storySelectedSavedCharacterId === characterId) setStorySelectedSavedCharacterId(null);
    try {
      await fetch(`/api/story-video/characters?userId=${user.id}&id=${characterId}`, { method: "DELETE" });
    } catch {
      loadSavedStoryCharacters(user.id);
    }
  }

  useEffect(() => {
    return () => {
      if (storyPollRef.current) clearInterval(storyPollRef.current);
    };
  }, []);

  // "Video từ ý tưởng truyện": tải danh sách model ảnh/video từ catalog 1 lần khi vào trang, chọn sẵn
  // model đầu tiên mỗi loại.
  useEffect(() => {
    fetch("/api/story-video/models?miniAppId=video-tu-y-tuong")
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.imageModels)) {
          setStoryImageModels(data.imageModels);
          const first = data.imageModels[0];
          if (first) {
            setStoryImageModelKey(first.key);
            if (first.resolution_price_vnd) setStoryResolutionKey(Object.keys(first.resolution_price_vnd)[0]);
          }
        }
        if (Array.isArray(data.videoModels)) {
          setStoryVideoModels(data.videoModels);
          const first = data.videoModels[0];
          if (first) {
            setStoryVideoModelKey(first.key);
            if (first.duration_price_vnd) setStoryDurationKey(Object.keys(first.duration_price_vnd)[0]);
          }
        }
        if (data.genreThumbnails && typeof data.genreThumbnails === "object") {
          setStoryGenreThumbnails(data.genreThumbnails);
        }
        if (typeof data.enableSpeedSlider === "boolean") setStoryEnableSpeedSlider(data.enableSpeedSlider);
      })
      .catch(() => {});
  }, []);

  // Từ 2 nhân vật trở lên bắt buộc dùng model hỗ trợ nhiều ảnh tham chiếu (multi_image) — đã kiểm
  // chứng qua test thật chỉ loại model này ghép được nhiều người vào 1 cảnh. Tự chuyển sang model
  // multi_image đầu tiên nếu model đang chọn không hỗ trợ, tránh khách bấm chạy rồi mới bị lỗi. Ảnh
  // Bối cảnh/Địa điểm và ảnh Vật phẩm riêng cũng cần multi_image (thêm ảnh tham chiếu nữa) nên dùng
  // chung điều kiện — thiếu điều kiện vật phẩm trước đây khiến job chỉ có vật phẩm (không kèm nhiều
  // nhân vật/địa điểm) âm thầm bỏ qua hẳn ảnh vật phẩm vì vẫn ở model 1-ảnh mặc định (xác nhận qua
  // job thật #127: item_reference_urls có dữ liệu nhưng image_model vẫn là flux-pro/kontext).
  useEffect(() => {
    // SỬA (phản hồi thật user, khôi phục lại -- kết luận cuối: gửi tọa độ bằng CHỮ giúp MỌI model đặt
    // đúng vị trí gần đúng, không chỉ riêng GPT Image 2 Edit mới làm được như tưởng ban đầu) -- bỏ hẳn
    // nhánh ép ngược model khi có mask vị trí, không cho tự đổi model nữa. Cảnh báo nhỏ (không phải ép
    // ngược) hiện khi chọn model không hỗ trợ mask_url nằm ở onChange của chính dropdown, bên dưới.
    if (storyLocationReferenceMaskUrl) return;
    if (storyExtraCharacters.length === 0 && !storyLocationReference && storyPrimaryItemReferences.length === 0) return;
    const current = storyImageModels.find((m) => m.key === storyImageModelKey);
    if (current && !current.multi_image) {
      const fallback = storyImageModels.find((m) => m.multi_image);
      if (fallback) setStoryImageModelKey(fallback.key);
    }
  }, [
    storyExtraCharacters.length,
    storyLocationReference,
    storyLocationReferenceMaskUrl,
    storyPrimaryItemReferences.length,
    storyImageModels,
    storyImageModelKey,
  ]);

  // "Video từ ý tưởng truyện": tự khôi phục job gần nhất còn dở dang khi khách quay lại trang (đóng
  // tab/tắt máy giữa chừng) — trước đây mọi tiến trình chỉ nằm trong state trình duyệt nên tắt đi là
  // mất, dù job vẫn đang chạy/đã hoàn thành phía server. Bao gồm cả "failed" vì job này có 2 lượt trừ
  // credit riêng (ảnh/video) — lỗi ở bước video không có nghĩa ảnh đã tạo (đã trả tiền) cũng mất theo.
  useEffect(() => {
    if (!user || storyJobId) return;
    fetch(`/api/story-video/active?userId=${user.id}`)
      .then((res) => res.json())
      .then(async (data) => {
        const job = data.job;
        if (!job) return;
        setStoryJobId(job.id);
        if (job.storyDescription) setInput(job.storyDescription);
        if (Array.isArray(job.characterImageUrls) && job.characterImageUrls.length > 0) {
          setStoryCharacterImages(job.characterImageUrls);
        }
        if (job.locationReferenceUrl) setStoryLocationReference(job.locationReferenceUrl);
        if (job.locationReferenceMaskUrl) setStoryLocationReferenceMaskUrl(job.locationReferenceMaskUrl);
        restoreLocationMaskZones(job.locationReferenceMaskZones);
        // Job 1 nhân vật không có toạ độ vùng (chỉ có ảnh mask) — dò lại từ ảnh mask để vẽ đè lên ảnh Bối cảnh.
        if (job.locationReferenceMaskUrl && !(Array.isArray(job.locationReferenceMaskZones) && job.locationReferenceMaskZones.length > 0)) {
          restoreSingleMaskRect(job.locationReferenceMaskUrl);
        }
        setStoryRunning(true);
        setStoryStatusText("Đang khôi phục công việc đang làm dở...");
        try {
          const res = await fetch(`/api/story-video/status?jobId=${job.id}`);
          const statusData = await res.json();
          if (Array.isArray(statusData.scenes)) setStoryScenes(statusData.scenes);
          setStoryStatus(statusData.status ?? null);
          if (statusData.characterSheetUrl) setStoryCharacterSheetUrl(statusData.characterSheetUrl);
          if (statusData.characterSource) setStoryCharacterSource(statusData.characterSource);
          if (statusData.status === "done" && statusData.outputUrl) {
            setStoryResult(statusData.outputUrl);
            setStoryRunning(false);
            setStoryStatusText(null);
          } else if (statusData.status === "character_ready" || statusData.status === "images_ready") {
            setStoryRunning(false);
            setStoryStatusText(statusData.statusText ?? null);
          } else if (statusData.status === "failed" || statusData.status === "cancelled") {
            setStoryError(
              statusData.status === "cancelled"
                ? statusData.errorMessage ?? "Đã dừng theo yêu cầu của bạn"
                : statusData.errorMessage ?? "Tạo video thất bại, credit đã được hoàn"
            );
            setStoryRunning(false);
            setStoryStatusText(null);
          } else {
            setStoryStatusText(statusData.statusText ?? "Đang xử lý...");
            pollStoryVideoStatus(job.id);
          }
        } catch {
          setStoryRunning(false);
          setStoryStatusText(null);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // "Video từ ý tưởng truyện": giá tăng theo số phân cảnh (2-8) + model/tỉ lệ/độ phân giải/thời
  // lượng đã chọn — tính lại mỗi khi đổi.
  useEffect(() => {
    if (!storyImageModelKey || !storyVideoModelKey) return;
    const params2 = new URLSearchParams({
      miniAppId: "video-tu-y-tuong",
      numScenes: String(numScenes),
      imageModelKey: storyImageModelKey,
      videoModelKey: storyVideoModelKey,
    });
    if (storyResolutionKey) params2.set("resolutionKey", storyResolutionKey);
    if (storyDurationKey) params2.set("durationKey", storyDurationKey);
    if (storyContinuousMotion) params2.set("continuousMotion", "1");
    fetch(`/api/story-video/price?${params2.toString()}`)
      .then((res) => res.json())
      .then((data) => {
        if (typeof data.imageCost === "number") setStoryImageCost(data.imageCost);
        if (typeof data.videoCost === "number") setStoryVideoCost(data.videoCost);
        if (typeof data.characterCost === "number") setStoryCharacterCost(data.characterCost);
      })
      .catch(() => {});
  }, [numScenes, storyImageModelKey, storyVideoModelKey, storyResolutionKey, storyDurationKey, storyContinuousMotion]);

  if (!app) {
    return null;
  }

  const relatedApps = MINI_APPS.filter(
    (item) => item.category === app.category && item.id !== app.id
  ).slice(0, 3);

  // Nén/resize ảnh NGAY trên trình duyệt trước khi tạo base64 để tải lên — ảnh điện thoại chụp
  // thường 3-8MB, base64 hoá phình thêm ~33% rồi còn phải đi 2 chặng mạng (trình duyệt → Vercel →
  // Supabase Storage), là nguyên nhân chính khiến tải ảnh chậm. Các model AI tạo ảnh xử lý ảnh tham
  // chiếu ở độ phân giải nội bộ thấp hơn maxDimension này nhiều, nên thu nhỏ không làm giảm chất
  // lượng AI nhận diện nhân vật — chỉ giảm dung lượng file thật sự cần gửi đi.
  // SỬA (phản hồi thật user: tải ảnh từ máy lên rất chậm/"Failed to fetch" dù mạng/đăng nhập bình
  // thường — nghi do ảnh gốc nặng, ảnh chụp điện thoại thường 5-15MB, nén 1 lần ở mức cố định (85%)
  // có thể vẫn ra file khá nặng với ảnh nhiều chi tiết). Giờ nén NHIỀU LƯỢT, hạ dần chất lượng tới khi
  // dưới ngưỡng mục tiêu (~900KB) hoặc hết lượt thử — giảm hẳn dữ liệu phải gửi lên, đỡ phụ thuộc vào
  // tốc độ đường truyền tải lên của khách.
  async function compressImageFile(file: File, maxDimension = 1800, quality = 0.85): Promise<string> {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    // GIF động: canvas chỉ lấy được 1 khung hình tĩnh, sẽ mất hoạt ảnh — giữ nguyên gốc, không nén.
    if (file.type === "image/gif") return dataUrl;
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Không đọc được ảnh"));
        el.src = dataUrl;
      });
      const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
      const width = Math.round(img.width * scale);
      const height = Math.round(img.height * scale);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return dataUrl;
      ctx.drawImage(img, 0, 0, width, height);

      // SỬA (phản hồi thật user: nén quá tay dễ làm AI nhận diện sai, nhất là ảnh nhân vật cần rõ nét
      // mặt) — nâng ngưỡng mục tiêu lên 1.5MB (trước 900KB) và sàn chất lượng thấp nhất lên 60% (trước
      // 40%, mức đó đã thấy rõ vết nén/vỡ khối). Đổi lại ảnh rất nặng sẽ không nén nhanh bằng trước,
      // nhưng ưu tiên đúng: chất lượng AI nhận diện quan trọng hơn vài giây tải lên.
      const TARGET_BYTES = 1.5 * 1024 * 1024;
      const qualitySteps = [quality, 0.75, 0.6];
      let best = canvas.toDataURL("image/jpeg", qualitySteps[0]);
      for (let i = 1; i < qualitySteps.length; i++) {
        // base64 nặng hơn byte gốc ~33% — ước lượng nhanh từ độ dài chuỗi, không cần decode lại.
        if (best.length * 0.75 <= TARGET_BYTES) break;
        best = canvas.toDataURL("image/jpeg", qualitySteps[i]);
      }
      return best;
    } catch {
      // Nén lỗi (trình duyệt cũ, ảnh hỏng...) — dùng ảnh gốc, không chặn khách tải lên.
      return dataUrl;
    }
  }

  // Sinh ảnh mask đen/trắng cùng kích thước ẢNH GỐC (naturalW/naturalH) từ N vùng chữ nhật đã khoanh
  // (toạ độ chuẩn hoá 0..1, mỗi vùng ứng với 1 nhân vật) — TẤT CẢ vùng đều tô trắng chung 1 ảnh (mask
  // không tự phân biệt vùng nào cho ai, xem lib/story-video.ts: describeMaskZonePosition dùng toạ độ
  // riêng để viết chỉ dẫn văn bản gán từng vùng cho đúng người). Dùng PNG (không nén mất dữ liệu) để
  // giữ đúng biên trắng/đen sắc nét.
  function generateLocationMaskDataUrl(
    rects: { x: number; y: number; w: number; h: number }[],
    naturalW: number,
    naturalH: number
  ): string {
    const canvas = document.createElement("canvas");
    canvas.width = naturalW;
    canvas.height = naturalH;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, naturalW, naturalH);
    ctx.fillStyle = "white";
    rects.forEach((rect) => ctx.fillRect(rect.x * naturalW, rect.y * naturalH, rect.w * naturalW, rect.h * naturalH));
    return canvas.toDataURL("image/png");
  }

  // SỬA (phản hồi thật user: "khi tạo ảnh vị trí trong ảnh không đúng như vị trí đã chọn" — hệ thống
  // "Chọn vị trí đứng" (locationPositions, bấm 1 điểm + xem trước 3D — tính năng vừa sửa cả phiên này)
  // trước đây CHƯA BAO GIỜ được nối vào bước tạo ảnh/video thật, chỉ là công cụ xem trước) — quy đổi mỗi
  // điểm đã chọn (x,y chuẩn hoá 0..1, y = vị trí CHÂN/đứng trên mặt đất, đúng quy ước đã dùng cho
  // LocationPositionStage3D) thành 1 vùng chữ nhật đặt nhân vật rồi tái dùng generateLocationMaskDataUrl
  // ở trên — đáy khung đặt đúng tại y (chân chạm đất), giữa khung canh theo x. PLACEMENT_W/H là tỉ lệ
  // khung hình người đứng ước lượng (không cần chính xác tuyệt đối, chỉ cần đủ để model AI hiểu VÙNG nào
  // nên đặt nhân vật vào, không phải khung giới hạn cứng).
  // SỬA (phản hồi thật user: "kích thước to quá" — xác nhận qua test thật, console log: mask tạo/gửi
  // đúng, nền ảnh giữ y hệt ảnh gốc (chứng tỏ model nhận đúng mask), nhưng vị trí đặt nhân vật trong
  // vùng trắng vẫn lệch khá xa (model tuân thủ "giữ nguyên vùng đen" tốt hơn hẳn "đặt đúng vùng
  // trắng") — thu nhỏ khung từ 22%x50% xuống 10%x25%, khung nhỏ hơn giảm diện tích model có thể "trôi"
  // ra ngoài ý đã đánh dấu.
  // SỬA tiếp (phản hồi thật user: "vẽ to quá" -- vẫn còn to dù đã giảm từ 22%x50% xuống 10%x25%) --
  // giảm tiếp xuống 6%x15%.
  const PLACEMENT_BOX_W = 0.06;
  const PLACEMENT_BOX_H = 0.15;
  function generatePositionMaskDataUrl(positions: { x: number; y: number }[], naturalW: number, naturalH: number): string {
    const rects = positions.map((p) => ({
      x: Math.max(0, Math.min(1 - PLACEMENT_BOX_W, p.x - PLACEMENT_BOX_W / 2)),
      y: Math.max(0, Math.min(1 - PLACEMENT_BOX_H, p.y - PLACEMENT_BOX_H)),
      w: PLACEMENT_BOX_W,
      h: PLACEMENT_BOX_H,
    }));
    return generateLocationMaskDataUrl(rects, naturalW, naturalH);
  }

  // Đọc kích thước thật (naturalWidth/Height) của 1 ảnh từ URL — cần để sinh mask đúng tỉ lệ ảnh gốc
  // (mask phải cùng kích thước ảnh, theo yêu cầu fal-ai/gpt-image-2/edit), không thể lấy từ thẻ <img>
  // đang hiển thị (có thể bị CSS co giãn khác kích thước thật).
  function loadImageNaturalSize(url: string): Promise<{ w: number; h: number }> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => reject(new Error("Không tải được ảnh để đo kích thước"));
      img.src = url;
    });
  }

  function handleLocationMaskPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const bounds = e.currentTarget.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) return; // khung chưa có kích thước (đang ẩn) — tránh chia cho 0 ra NaN
    const x = Math.min(Math.max((e.clientX - bounds.left) / bounds.width, 0), 1);
    const y = Math.min(Math.max((e.clientY - bounds.top) / bounds.height, 0), 1);
    storyLocationMaskDragStartRef.current = { x, y };
    setStoryLocationMaskRect({ x, y, w: 0, h: 0 });
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleLocationMaskPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const start = storyLocationMaskDragStartRef.current;
    if (!start) return;
    // Không còn nút chuột nào đang giữ = lượt kéo đã kết thúc (sự kiện nhả chuột bị mất, vd nhả ngoài khung
    // hoặc kéo nhanh) — nếu không dừng ở đây, cờ kéo bị kẹt và vùng tự chạy theo chuột khi chỉ rê qua ảnh.
    if (e.buttons === 0) {
      storyLocationMaskDragStartRef.current = null;
      return;
    }
    const bounds = e.currentTarget.getBoundingClientRect();
    const x = Math.min(Math.max((e.clientX - bounds.left) / bounds.width, 0), 1);
    const y = Math.min(Math.max((e.clientY - bounds.top) / bounds.height, 0), 1);
    setStoryLocationMaskRect({ x: Math.min(start.x, x), y: Math.min(start.y, y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) });
  }

  function handleLocationMaskPointerUp() {
    storyLocationMaskDragStartRef.current = null;
  }

  // 1 nhân vật (mặc định) — giữ đúng luồng cũ, đơn giản: vẽ xong 1 vùng, bấm là xong ngay, không cần
  // bước "Lưu vị trí" trung gian như luồng nhiều nhân vật bên dưới.
  function handleConfirmLocationMask() {
    if (!storyLocationMaskRect || !storyLocationImageNaturalSize) return;
    if (storyLocationMaskRect.w < STORY_MASK_MIN_FRACTION || storyLocationMaskRect.h < STORY_MASK_MIN_FRACTION) return; // vùng quá nhỏ, coi như chưa chọn
    const dataUrl = generateLocationMaskDataUrl([storyLocationMaskRect], storyLocationImageNaturalSize.w, storyLocationImageNaturalSize.h);
    setStoryLocationReferenceMaskUrl(dataUrl);
    // Lưu vùng đã chọn thành "vị trí của nhân vật #1" để vẽ đè lên ảnh Bối cảnh (cùng cơ chế nhiều nhân vật).
    setStoryLocationMaskAssignments([{ characterPosition: 0, rect: storyLocationMaskRect }]);
    setStoryLocationMaskEditorOpen(false);
  }

  // Khôi phục job 1 nhân vật: server chỉ lưu ẢNH mask (không lưu toạ độ) — dò lại hình chữ nhật trắng từ chính
  // ảnh mask để vẽ đè lên ảnh Bối cảnh. Lỗi (vd trình duyệt chặn đọc ảnh khác nguồn) thì bỏ qua, chỉ mất khung
  // vẽ đè, mask vẫn dùng bình thường.
  function restoreSingleMaskRect(maskUrl: string) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const scale = Math.min(1, 240 / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        let minX = w;
        let minY = h;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (data[(y * w + x) * 4] > 200) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < 0) return;
        setStoryLocationMaskAssignments((prev) =>
          prev.length > 0
            ? prev
            : [{ characterPosition: 0, rect: { x: minX / w, y: minY / h, w: (maxX - minX + 1) / w, h: (maxY - minY + 1) / h } }]
        );
      } catch {}
    };
    img.src = maskUrl;
  }

  // NHIỀU nhân vật — lưu vùng vừa vẽ cho ĐÚNG nhân vật đang chọn (storyLocationMaskActiveCharacter),
  // ghi đè nếu người đó đã có vùng trước đó, rồi tự chuyển sang nhân vật kế tiếp CHƯA có vùng (nếu
  // còn) để khách không phải tự bấm chọn từng người theo đúng thứ tự.
  function handleSaveLocationMaskAssignment(characterOptions: { position: number; label: string }[]) {
    if (!storyLocationMaskRect) return;
    if (storyLocationMaskRect.w < STORY_MASK_MIN_FRACTION || storyLocationMaskRect.h < STORY_MASK_MIN_FRACTION) return;
    const rect = storyLocationMaskRect;
    storyLocationMaskDragStartRef.current = null;
    const updatedAssignments = [
      ...storyLocationMaskAssignments.filter((a) => a.characterPosition !== storyLocationMaskActiveCharacter),
      { characterPosition: storyLocationMaskActiveCharacter, rect },
    ];
    commitLocationMaskAssignments(updatedAssignments);
    const assignedPositions = new Set(updatedAssignments.map((a) => a.characterPosition));
    const next = characterOptions.find((c) => !assignedPositions.has(c.position));
    if (next) {
      // Còn người chưa gán — chuyển sang người đó, ô vẽ để trống chờ khách vẽ mới cho người này.
      setStoryLocationMaskActiveCharacter(next.position);
      setStoryLocationMaskRect(null);
    } else {
      // SỬA (xác nhận thật qua ảnh chụp khách gửi): trước đây luôn setStoryLocationMaskRect(null) ở
      // đây — khi vừa lưu xong NGƯỜI CUỐI CÙNG (không còn ai chưa gán), ô vừa vẽ bị xoá trắng ngay lập
      // tức dù đã lưu thành công (chip vẫn có ✓), khiến khách tưởng nhầm "vị trí chưa lưu" vì không
      // thấy ô nào trên ảnh cho tới khi bấm lại đúng chip đó. Giữ nguyên ô vừa vẽ hiển thị luôn thay vì
      // xoá trắng khi không còn ai để tự động chuyển sang.
      setStoryLocationMaskRect(rect);
    }
  }

  // Đặt danh sách vị trí mới VÀ sinh lại ảnh mask ngay (không chờ bấm "Xong") — mask gửi lên server luôn khớp
  // đúng các vị trí đang hiện trên ảnh, không có tình trạng "đã lưu vị trí nhưng mask cũ/thiếu".
  function commitLocationMaskAssignments(next: { characterPosition: number; rect: { x: number; y: number; w: number; h: number } }[]) {
    setStoryLocationMaskAssignments(next);
    if (next.length === 0 || !storyLocationImageNaturalSize) {
      setStoryLocationReferenceMaskUrl(null);
      return;
    }
    setStoryLocationReferenceMaskUrl(
      generateLocationMaskDataUrl(
        next.map((a) => a.rect),
        storyLocationImageNaturalSize.w,
        storyLocationImageNaturalSize.h
      )
    );
  }

  function handleRemoveLocationMaskAssignment(characterPosition: number) {
    commitLocationMaskAssignments(storyLocationMaskAssignments.filter((a) => a.characterPosition !== characterPosition));
    if (characterPosition === storyLocationMaskActiveCharacter) setStoryLocationMaskRect(null);
  }

  // Gộp mọi vùng đã "Lưu vị trí" thành 1 ảnh mask duy nhất, đóng khung chọn — dùng cho luồng NHIỀU
  // nhân vật (nút "Xong"). Không làm gì nếu chưa gán vùng nào (giữ nguyên mask cũ nếu có, hoặc vẫn null).
  function handleFinishLocationMask() {
    if (storyLocationMaskAssignments.length === 0 || !storyLocationImageNaturalSize) {
      setStoryLocationMaskEditorOpen(false);
      return;
    }
    const dataUrl = generateLocationMaskDataUrl(
      storyLocationMaskAssignments.map((a) => a.rect),
      storyLocationImageNaturalSize.w,
      storyLocationImageNaturalSize.h
    );
    setStoryLocationReferenceMaskUrl(dataUrl);
    setStoryLocationMaskEditorOpen(false);
  }

  function handleClearLocationMask() {
    setStoryLocationReferenceMaskUrl(null);
    setStoryLocationMaskRect(null);
    setStoryLocationMaskAssignments([]);
    setStoryLocationMaskActiveCharacter(0);
  }

  // Khôi phục job dở dang — dựng lại storyLocationMaskAssignments từ dữ liệu server (chỉ có ở job
  // nhiều nhân vật) để khách "Chọn lại vị trí đứng" vẫn thấy đúng các vùng đã gán trước đó.
  function restoreLocationMaskZones(zones: unknown) {
    if (!Array.isArray(zones)) return;
    const assignments = zones
      .filter(
        (z): z is { position: number; xPct: number; yPct: number; wPct: number; hPct: number } =>
          !!z && typeof z === "object" && typeof (z as Record<string, unknown>).position === "number"
      )
      .map((z) => ({ characterPosition: z.position, rect: { x: z.xPct, y: z.yPct, w: z.wPct, h: z.hPct } }));
    if (assignments.length > 0) setStoryLocationMaskAssignments(assignments);
  }

  async function uploadOutfitSwapImage(dataUrl: string): Promise<string> {
    // Nút "+" ở prompt bar mới cho bấm tải ảnh TRƯỚC khi đăng nhập (chỉ nút "Tạo" cuối mới chặn đăng
    // nhập) — trước đây dùng user!.id (ép bỏ qua kiểm tra null) nên khách chưa đăng nhập bấm "+" tải
    // ảnh bị crash thẳng "Cannot read properties of null (reading 'id')" thay vì thấy lỗi dễ hiểu.
    if (!user) throw new Error("Vui lòng đăng nhập trước khi tải ảnh lên");
    return uploadImageDirect(dataUrl, "/api/outfit-swap/upload", "outfit-swap-uploads");
  }
  function pollStoryVideoStatus(jobId: number) {
    storyPollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/story-video/status?jobId=${jobId}`);
        const data = await res.json();

        if (Array.isArray(data.scenes)) setStoryScenes(data.scenes);
        if (Array.isArray(data.scenePreviews)) setStoryScenePreviews(data.scenePreviews);
        if (data.characterAngleUrls) setStoryCharacterAngleUrlsForPreview(data.characterAngleUrls);
        setStoryStatus(data.status ?? null);
        if (data.characterSheetUrl) setStoryCharacterSheetUrl(data.characterSheetUrl);
        if (data.characterSource) setStoryCharacterSource(data.characterSource);
        setStoryJobCharacters(Array.isArray(data.characters) ? data.characters : null);
        if (data.locationReferenceUrl) setStoryLocationReference(data.locationReferenceUrl);
        if (data.locationReferenceMaskUrl) setStoryLocationReferenceMaskUrl(data.locationReferenceMaskUrl);
        restoreLocationMaskZones(data.locationReferenceMaskZones);

        if (data.status === "done" && data.outputUrl) {
          if (storyPollRef.current) clearInterval(storyPollRef.current);
          setStoryResult(data.outputUrl);
          setStoryRunning(false);
          setStoryStatusText(null);
        } else if (data.status === "scenes_ready") {
          // Dừng poll — job đang chờ khách xem preview bố cục MIỄN PHÍ (chưa tốn credit) rồi tự bấm
          // "Tạo ảnh" (handleContinueToImages), không có gì chạy ngầm nữa.
          if (storyPollRef.current) clearInterval(storyPollRef.current);
          setStoryRunning(false);
          setStoryStatusText(data.statusText ?? null);
        } else if (data.status === "character_ready") {
          // Dừng poll — job đang chờ khách xem/duyệt ảnh Character, tự bấm "Tạo lại" hoặc
          // "Tiếp tục chia cảnh", không có gì chạy ngầm nữa.
          if (storyPollRef.current) clearInterval(storyPollRef.current);
          setStoryRunning(false);
          setStoryStatusText(data.statusText ?? null);
        } else if (data.status === "images_ready") {
          // Dừng poll — job đang chờ khách xem ảnh và tự bấm "Tạo video", không có gì chạy ngầm nữa.
          if (storyPollRef.current) clearInterval(storyPollRef.current);
          setStoryRunning(false);
          setStoryStatusText(data.statusText ?? null);
        } else if (data.status === "failed" || data.status === "cancelled") {
          if (storyPollRef.current) clearInterval(storyPollRef.current);
          setStoryError(
            data.status === "cancelled" ? data.errorMessage ?? "Đã dừng theo yêu cầu của bạn" : data.errorMessage ?? "Tạo video thất bại, credit đã được hoàn"
          );
          setStoryRunning(false);
          setStoryStatusText(null);
        } else if (data.statusText) {
          setStoryStatusText(data.statusText);
        }
      } catch {
        // bỏ qua lỗi mạng tạm thời, vòng poll tiếp theo sẽ thử lại
      }
    }, 4000);
  }

  // Poll riêng cho tạo lại 1 cảnh — khác pollStoryVideoStatus vì job.status đã ở "images_ready"/"failed"
  // từ trước (không đổi khi tạo lại 1 cảnh), nên không thể dùng chung vòng poll đó (nó dừng ngay lập
  // tức khi thấy status "images_ready"). CHỈ cập nhật storyScenes khi ảnh cảnh này đã có url mới —
  // không cập nhật lúc còn null, tránh làm lệch storySceneImages (effect đồng bộ lọc bỏ null nên 1
  // cảnh null giữa chừng sẽ làm co mảng, dịch chuyển sai vị trí các ảnh khác). Ảnh cũ vẫn hiện nguyên
  // (kèm overlay đang xử lý) cho tới khi có ảnh mới thay hẳn.
  function pollSceneRegenerate(jobId: number, sceneId: number) {
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/story-video/status?jobId=${jobId}`);
        const data = await res.json();
        const scene = Array.isArray(data.scenes)
          ? data.scenes.find((s: { id: number; imageUrl: string | null }) => s.id === sceneId)
          : null;
        if (scene?.imageUrl) {
          setStoryScenes(data.scenes);
          clearInterval(interval);
          setStoryRegeneratingSceneId((cur) => (cur === sceneId ? null : cur));
        }
      } catch {
        // bỏ qua lỗi mạng tạm thời, vòng poll tiếp theo sẽ thử lại
      }
    }, 4000);
    setTimeout(() => {
      clearInterval(interval);
      setStoryRegeneratingSceneId((cur) => (cur === sceneId ? null : cur));
    }, 120000);
  }

  async function handleRegenerateScene(sceneId: number) {
    if (!user || !storyJobId) return;
    setStoryRegeneratingSceneId(sceneId);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/regenerate-scene", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, sceneId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryRegeneratingSceneId(null);
        return;
      }
      window.dispatchEvent(new Event("balance-updated"));
      pollSceneRegenerate(storyJobId, sceneId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryRegeneratingSceneId(null);
    }
  }

  // Poll cho tạo lại ảnh chế độ chuyển động liên tục — theo dõi VỊ TRÍ (không phải sceneId, xem
  // handleRegenerateContinuousScene) vì ảnh mới có thể được ghi vào 1 cảnh KHÁC (cảnh liền trước) rồi
  // copy sang image_url của đúng vị trí này.
  function pollContinuousSceneRegenerate(jobId: number, position: number, previousUrl: string | null) {
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/story-video/status?jobId=${jobId}`);
        const data = await res.json();
        const scene = Array.isArray(data.scenes)
          ? data.scenes.find((s: { position: number; imageUrl: string | null }) => s.position === position)
          : null;
        if (scene?.imageUrl && scene.imageUrl !== previousUrl) {
          setStoryScenes(data.scenes);
          clearInterval(interval);
          setStoryRegeneratingContinuousPosition((cur) => (cur === position ? null : cur));
        }
      } catch {
        // bỏ qua lỗi mạng tạm thời, vòng poll tiếp theo sẽ thử lại
      }
    }, 4000);
    setTimeout(() => {
      clearInterval(interval);
      setStoryRegeneratingContinuousPosition((cur) => (cur === position ? null : cur));
    }, 120000);
  }

  async function handleRegenerateContinuousScene(position: number) {
    if (!user || !storyJobId) return;
    const previousUrl = storyScenes?.find((s) => s.position === position)?.imageUrl ?? null;
    setStoryRegeneratingContinuousPosition(position);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/regenerate-continuous-scene", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: storyJobId, position }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryRegeneratingContinuousPosition(null);
        return;
      }
      window.dispatchEvent(new Event("balance-updated"));
      pollContinuousSceneRegenerate(storyJobId, position, previousUrl);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryRegeneratingContinuousPosition(null);
    }
  }

  // "Kiểm tra thiếu chi thể" — nút thủ công, không trừ credit, gọi trực tiếp qua sceneId+imageUrl.
  async function handleCheckSceneAnatomy(sceneId: number, imageUrl: string) {
    setStoryAnatomyChecking((prev) => ({ ...prev, [sceneId]: true }));
    try {
      const res = await fetch("/api/story-video/check-scene-anatomy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl, miniAppId: "video-tu-y-tuong" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra khi kiểm tra");
        return;
      }
      setStoryAnatomyResults((prev) => ({ ...prev, [sceneId]: { ok: data.ok, issue: data.issue } }));
    } catch {
      setStoryError("Không kết nối được tới server");
    } finally {
      setStoryAnatomyChecking((prev) => ({ ...prev, [sceneId]: false }));
    }
  }

  // "Kiểm tra lệch ảnh đầu/cuối" — chỉ áp dụng cảnh có đủ image_url + endImageUrl (chuyển động liên
  // tục), không trừ credit.
  async function handleCheckSceneContinuity(sceneId: number, startImageUrl: string, endImageUrl: string) {
    setStoryContinuityChecking((prev) => ({ ...prev, [sceneId]: true }));
    try {
      const res = await fetch("/api/story-video/check-scene-continuity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startImageUrl, endImageUrl, miniAppId: "video-tu-y-tuong" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra khi kiểm tra");
        return;
      }
      setStoryContinuityResults((prev) => ({ ...prev, [sceneId]: { ok: data.ok, issue: data.issue } }));
    } catch {
      setStoryError("Không kết nối được tới server");
    } finally {
      setStoryContinuityChecking((prev) => ({ ...prev, [sceneId]: false }));
    }
  }

  // Poll riêng cho tạo lại VIDEO 1 cảnh — cùng khuôn pollSceneRegenerate (ảnh) nhưng theo dõi videoUrl
  // thay vì imageUrl. job.status không đổi khi tạo lại 1 cảnh (có thể đã "done" từ trước), nên không
  // dùng chung pollStoryVideoStatus (nó dừng ngay khi thấy "done").
  function pollSceneVideoRegenerate(jobId: number, sceneId: number) {
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/story-video/status?jobId=${jobId}`);
        const data = await res.json();
        const scene = Array.isArray(data.scenes)
          ? data.scenes.find((s: { id: number; videoUrl: string | null }) => s.id === sceneId)
          : null;
        if (scene?.videoUrl) {
          setStoryScenes(data.scenes);
          clearInterval(interval);
          setStoryRegeneratingVideoSceneId((cur) => (cur === sceneId ? null : cur));
          // Server có thể đã ghép lại thành video cuối mới (khi tất cả cảnh đã có video) -> lấy luôn
          // outputUrl mới nhất để khách thấy đúng bản đã cập nhật, không phải bản ghép cũ.
          if (data.status === "done" && data.outputUrl) setStoryResult(data.outputUrl);
        }
      } catch {
        // bỏ qua lỗi mạng tạm thời, vòng poll tiếp theo sẽ thử lại
      }
    }, 4000);
    setTimeout(() => {
      clearInterval(interval);
      setStoryRegeneratingVideoSceneId((cur) => (cur === sceneId ? null : cur));
    }, 180000);
  }

  async function handleRegenerateSceneVideo(sceneId: number, customPrompt?: string) {
    if (!user || !storyJobId) return;
    setStoryRegeneratingVideoSceneId(sceneId);
    setStoryEditingPromptSceneId(null);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/regenerate-scene-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, sceneId, customPrompt }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryRegeneratingVideoSceneId(null);
        return;
      }
      window.dispatchEvent(new Event("balance-updated"));
      pollSceneVideoRegenerate(storyJobId, sceneId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryRegeneratingVideoSceneId(null);
    }
  }

  async function handleRegenerateCharacter() {
    if (!user || !storyJobId) return;
    setStoryRegeneratingCharacter(true);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/regenerate-character", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, jobId: storyJobId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryRegeneratingCharacter(false);
        return;
      }
      window.dispatchEvent(new Event("balance-updated"));
      setStoryRegeneratingCharacter(false);
      setStoryRunning(true);
      setStoryCharacterSheetUrl(null);
      setStoryStatusText("Đang tạo lại ảnh Character...");
      pollStoryVideoStatus(storyJobId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryRegeneratingCharacter(false);
    }
  }

  // Tạo lại Character của ĐÚNG 1 người trong job nhiều nhân vật — mirror handleRegenerateCharacter()
  // nhưng nhắm đúng 1 "position", các người khác trong lưới giữ nguyên ảnh cũ.
  async function handleRegenerateJobCharacter(position: number) {
    if (!user || !storyJobId) return;
    setStoryRegeneratingJobCharacterPosition(position);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/regenerate-job-character", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, jobId: storyJobId, position }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryRegeneratingJobCharacterPosition(null);
        return;
      }
      window.dispatchEvent(new Event("balance-updated"));
      setStoryRunning(true);
      setStoryStatusText("Đang tạo lại ảnh Character...");
      pollStoryVideoStatus(storyJobId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryRegeneratingJobCharacterPosition(null);
    }
  }

  async function handleCheckCharacterImage() {
    if (storyCharacterImages.length === 0) return;
    setStoryCheckingImage(true);
    setStoryImageCheckResult(null);
    try {
      // Kiểm tra TOÀN BỘ ảnh đã tải — chỉ báo "đã là Character" khi TẤT CẢ đều là sheet sẵn.
      // Ảnh đã có URL thật (vd job dở dang được khôi phục) thì dùng thẳng, chỉ upload ảnh base64 mới.
      const imageUrls = await Promise.all(
        storyCharacterImages.map((img) => (img.startsWith("http") ? img : uploadOutfitSwapImage(img)))
      );
      const res = await fetch("/api/story-video/classify-character", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrls }),
      });
      const data = await res.json();
      setStoryImageCheckResult(res.ok && data.isSheet ? "sheet" : "photo");
    } catch {
      setStoryImageCheckResult(null);
    } finally {
      setStoryCheckingImage(false);
    }
  }

  async function handleSaveCharacter() {
    if (!user || !storyCharacterSheetUrl) return;
    setStorySavingCharacter(true);
    setStorySavedCharacterMsg(null);
    try {
      const res = await fetch("/api/story-video/characters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, imageUrl: storyCharacterSheetUrl, jobId: storyJobId ?? undefined }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.id) {
        setStorySavedCharacterMsg("Đã lưu vào thư viện Character.");
        // Chuyển ô "Ảnh nhân vật" sang hiển thị đúng Character vừa lưu (thay vì còn giữ ảnh thường gốc
        // đã tải lên) — khách không cần tự chọn lại từ thư viện, thấy ngay đây là Character đang dùng.
        const sheetUrl = storyCharacterSheetUrl;
        setStorySavedCharacters((prev) => [...prev, { id: data.id, imageUrl: sheetUrl, label: null }]);
        setStorySelectedSavedCharacterId(data.id);
        setStoryCharacterImages([]);
        loadSavedStoryCharacters(user.id);
      } else {
        setStorySavedCharacterMsg("Không lưu được, thử lại.");
      }
    } catch {
      setStorySavedCharacterMsg("Không kết nối được tới server");
    } finally {
      setStorySavingCharacter(false);
    }
  }

  async function handleContinueToScenes() {
    if (!user || !storyJobId || !input.trim()) return;
    storyCancelledRef.current = false;
    setStoryContinuingScenes(true);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/continue-to-scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: user.id,
          jobId: storyJobId,
          modelChatKey: storyModelChatKey,
          storyDescription: input.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryContinuingScenes(false);
        return;
      }
      // newBalance null = luồng 1 nhân vật, chưa trừ credit (chỉ chia cảnh, xem preview miễn phí trước) —
      // không cần phát sự kiện cập nhật số dư vì số dư chưa đổi. Luồng nhiều nhân vật vẫn trừ ngay như
      // cũ nên vẫn phát sự kiện bình thường.
      if (data.newBalance !== null) window.dispatchEvent(new Event("balance-updated"));
      setStoryContinuingScenes(false);
      if (storyCancelledRef.current) {
        fetch("/api/story-video/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: storyJobId }),
        }).catch(() => {});
        return;
      }
      setStoryRunning(true);
      setStoryStatusText("Đang chia phân cảnh...");
      pollStoryVideoStatus(storyJobId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryContinuingScenes(false);
    }
  }

  // Bước 2 của preview miễn phí (luồng 1 nhân vật) — khách đã xem bố cục Agent chọn ở status
  // "scenes_ready", bấm "Tạo ảnh" mới thật sự trừ credit + gọi model ảnh.
  // overrideJobId (tuỳ chọn): xem chú thích tương tự ở handleCancelStoryVideo -- gọi tiếp đúng 1 job cụ
  // thể từ ô trong lưới, tránh stale closure khi vừa setStoryJobId xong gọi luôn trong cùng 1 lần bấm.
  async function handleContinueToImages(overrideJobId?: number) {
    const targetJobId = overrideJobId ?? storyJobId;
    if (!user || !targetJobId) return;
    storyCancelledRef.current = false;
    setStoryJobId(targetJobId);
    setStoryContinuingImages(true);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/continue-to-images", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: targetJobId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryContinuingImages(false);
        return;
      }
      window.dispatchEvent(new Event("balance-updated"));
      setStoryContinuingImages(false);
      if (storyCancelledRef.current) {
        fetch("/api/story-video/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: targetJobId }),
        }).catch(() => {});
        return;
      }
      setStoryRunning(true);
      setStoryStatusText(`Đang tạo ảnh cho ${storyScenePreviews?.length ?? numScenes} phân cảnh...`);
      pollStoryVideoStatus(targetJobId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryContinuingImages(false);
    }
  }

  async function handleContinueToVideo() {
    if (!user || !storyJobId) return;
    setStoryActiveButton("video");
    setStoryContinuing(true);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/continue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, jobId: storyJobId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryContinuing(false);
        return;
      }
      window.dispatchEvent(new Event("balance-updated"));
      setStoryContinuing(false);
      setStoryRunning(true);
      setStoryStatusText("Đang tạo video cho từng phân cảnh...");
      pollStoryVideoStatus(storyJobId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryContinuing(false);
    }
  }

  // Khách chấp nhận bỏ cảnh mãi không tạo video được (vd bị model chặn nội dung) — ghép video cuối
  // chỉ từ các cảnh đã có video, không chờ đủ tất cả cảnh nữa.
  // Khách chủ động bấm "Dừng tạo" khi job đang chạy dở — dừng hẳn, xem cancelStoryVideoJob() trong
  // lib/story-video.ts (KHÔNG hoàn credit các cảnh đã tốn trước đó, đúng lựa chọn của khách).
  // overrideJobId (tuỳ chọn): gọi hủy đúng 1 job cụ thể từ ô trong lưới (vd "scenes_ready"), không phụ
  // thuộc storyJobId hiện tại -- cần vì setStoryJobId là async, gọi setStoryJobId(job.id) rồi gọi hàm
  // này ngay trong CÙNG 1 lần bấm vẫn đọc giá trị storyJobId CŨ (stale closure), không phải job.id vừa
  // set.
  async function handleCancelStoryVideo(overrideJobId?: number) {
    const targetJobId = overrideJobId ?? storyJobId;
    storyCancelledRef.current = true;
    if (storyPollRef.current) clearInterval(storyPollRef.current);
    // SỬA (phản hồi thật user: nút "Hủy" phải luôn thoát được trạng thái "Đang tạo..." kể cả khi
    // storyJobId chưa kịp set (request ban đầu còn treo, chưa có phản hồi trả về id) -- trước đây hàm
    // này return sớm nếu thiếu storyJobId, y hệt lỗi đang muốn sửa (không thoát được trạng thái treo).
    // Không có jobId thì không có gì để báo hủy phía server -- chỉ reset lại UI phía client.
    if (!user || !targetJobId) {
      setStoryRunning(false);
      setStoryStatusText(null);
      setStoryError("Đã hủy theo yêu cầu của bạn");
      return;
    }
    setStoryCancelling(true);
    try {
      const res = await fetch("/api/story-video/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: targetJobId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra khi dừng job");
        setStoryCancelling(false);
        return;
      }
      setStoryStatus("cancelled");
      setStoryError("Đã dừng theo yêu cầu của bạn");
      setStoryRunning(false);
      setStoryStatusText(null);
      setStoryContinuingImages(false);
      // SỬA (phản hồi thật user: "xóa khối này đi" -- khối storyError rời không còn hiện khi đang ở
      // lưới dự án) -- phải tải lại lưới để ô tương ứng đổi đúng sang trạng thái "cancelled" (xem nhánh
      // mới trong renderProjectJobTile), không thì ô vẫn kẹt ở trạng thái cũ (vd "scenes_ready"/spinner)
      // không ai biết job đã bị hủy.
      if (activeProjectId) loadProjectJobs();
    } catch {
      setStoryError("Không kết nối được tới server");
    } finally {
      setStoryCancelling(false);
    }
  }

  async function handleFinalizePartial() {
    if (!user || !storyJobId) return;
    setStoryFinalizingPartial(true);
    setStoryError(null);
    try {
      const res = await fetch("/api/story-video/finalize-partial", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, jobId: storyJobId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryFinalizingPartial(false);
        return;
      }
      setStoryRunning(true);
      setStoryStatusText("Đang ghép video từ các cảnh đã có...");
      pollStoryVideoStatus(storyJobId);
    } catch {
      setStoryError("Không kết nối được tới server");
    } finally {
      setStoryFinalizingPartial(false);
    }
  }

  async function handleRunStoryVideo() {
    const images = storyCharacterImages;
    const reuseId = storySelectedSavedCharacterId;
    // Bước này thường chỉ tạo Character, chưa cần Ý tưởng truyện — thứ đó bắt buộc ở bước "Tiếp tục
    // chia cảnh" sau. NGOẠI LỆ: khi dùng Character đã lưu từ thư viện (biết chắc 100%, không cần AI
    // kiểm tra lại), server sẽ chạy thẳng 1 lượt luôn tới chia cảnh nếu đã có Ý tưởng truyện — nên bắt
    // buộc nhập trước ở đây để chắc chắn kích hoạt được đường tắt đó (ảnh thường vẫn không cần, vì
    // server không biết trước có phải toàn bộ ảnh đã là sheet hay không).
    const hasMultipleCharacters = storyExtraCharacters.length > 0;
    // Chế độ "Mô tả bằng chữ" — không có ảnh, AI tự vẽ từ mô tả này (xem storyCharacterInputMode). Mỗi
    // nhân vật (kể cả #2+ bên dưới) độc lập chọn ảnh thật hoặc mô tả chữ.
    const usesAppearanceDescription = storyCharacterInputMode === "text" && !!storyCharacterAppearanceDescription.trim();
    if (!user || (!reuseId && !usesAppearanceDescription && images.length === 0) || !storyImageModelKey || !storyVideoModelKey) return;
    if (reuseId && !input.trim()) return;
    if (
      hasMultipleCharacters &&
      storyExtraCharacters.some(
        (s) => !s.reuseId && s.images.length === 0 && !(s.inputMode === "text" && s.appearanceDescription.trim())
      )
    ) {
      setStoryError("Có nhân vật chưa tải ảnh — xoá bớt hoặc tải ảnh cho đủ trước khi chạy");
      return;
    }
    // Luồng mặc định (1 nhân vật, AI tự vẽ ảnh, KHÔNG own-images) bắt buộc phải có kịch bản đã xác nhận
    // trước — đảm bảo giá hiện lúc "Tạo kịch bản" luôn khớp với giá thật lúc submit (không chia cảnh
    // ngầm bằng số cảnh cũ/mặc định nếu khách quên bấm nút). Own-images/nhiều nhân vật/chuyển động liên
    // tục/frame-chain không dùng bước kịch bản này (xem storyUsesScriptFlow).
    // 2 điều kiện TÁCH RIÊNG (trước đây gộp chung "input.trim() && !storyScriptActions" — khi ô Ý tưởng
    // truyện đang trống, cả cụm bị bỏ qua hoàn toàn vì short-circuit, cho lọt request preplannedActions=
    // null lên server và bị 400 "Danh sách hành động không hợp lệ"; xảy ra thật ở chế độ "AI tự vẽ" nhân
    // vật vì khách có thể điền xong mô tả nhân vật mà quên/chưa kịp viết Ý tưởng truyện).
    if (storyUsesScriptFlow && !input.trim()) {
      setStoryError("Nhập Ý tưởng truyện trước khi tạo ảnh phân cảnh");
      return;
    }
    if (storyUsesScriptFlow && (!storyScriptActions || storyScriptActions.length === 0)) {
      setStoryError('Bấm "Tạo kịch bản" trước khi tạo ảnh phân cảnh');
      return;
    }
    // Nếu khách bấm chạy ngay sau khi rời ô truyện, lượt gợi ý số cảnh (chạy nền từ onBlur) có thể
    // chưa kịp xong — tự đợi nốt ở đây, dùng biến cục bộ (không đọc numScenes từ state, tránh đọc
    // trúng giá trị cũ do setState là bất đồng bộ) để đảm bảo submit đúng số cảnh AI vừa tính. CHỈ áp
    // dụng luồng CHƯA nối kiến trúc "Tạo kịch bản" mới — luồng mặc định lấy thẳng số cảnh từ
    // storyScriptActions.length (đã set numScenes lúc "Tạo kịch bản" xong).
    let resolvedNumScenes = numScenes;
    if (!sceneCountChosen && !storyUseOwnSceneImages && !storyUsesScriptFlow && input.trim()) {
      const suggested = await fetchSuggestedSceneCount();
      if (suggested !== null) {
        resolvedNumScenes = suggested;
        setNumScenes(suggested);
        setSceneCountChosen(true);
      }
    }
    setStoryActiveButton("images");
    setStoryRunning(true);
    setStoryResult(null);
    setStoryError(null);
    setStoryScenes(null);
    setStoryStatus(null);
    setStoryJobId(null);
    setStoryCharacterSheetUrl(null);
    setStoryCharacterSource(null);
    setStorySavedCharacterMsg(null);

    let characterImageUrls: string[] = [];
    let primaryItemReferenceUrls: string[] = [];
    let characters:
      | {
          imageUrls: string[];
          reuseCharacterId?: number;
          skipCharacterCreation?: boolean;
          label?: string;
          itemReferenceUrls?: string[];
          appearanceDescription?: string;
        }[]
      | undefined;
    let locationReferenceUrl: string | undefined;
    let locationReferenceMaskUrl: string | undefined;
    if (!reuseId || storyPrimaryItemReferences.length > 0 || hasMultipleCharacters || storyLocationReference) {
      setStoryStatusText("Đang tải ảnh lên...");
      try {
        // SỬA (phản hồi thật user: "khi tạo ảnh vị trí trong ảnh không đúng như vị trí đã chọn" — hệ
        // thống "Chọn vị trí đứng" điểm-click mới (locationPositions) trước đây CHƯA BAO GIỜ được nối
        // vào bước tạo video thật, chỉ có hệ cũ kéo khung chữ nhật (storyLocationMaskRect) mới có tác
        // dụng) — nếu ảnh Bối cảnh đang gắn có vị trí đã chọn qua hệ mới, ƯU TIÊN dùng nó (quy đổi điểm
        // -> mask trắng/đen bằng generatePositionMaskDataUrl), chỉ rơi về mask hệ cũ (storyLocationReferenceMaskUrl)
        // khi không có dữ liệu hệ mới — không phá luồng cũ cho job nào chưa dùng tính năng điểm-click.
        let effectiveLocationMaskSource: string | null = storyLocationReferenceMaskUrl;
        const positionsForLocation = storyLocationReference ? locationPositions[storyLocationReference] : undefined;
        if (storyLocationReference && positionsForLocation && Object.keys(positionsForLocation).length > 0) {
          try {
            const { w, h } = await loadImageNaturalSize(storyLocationReference);
            effectiveLocationMaskSource = generatePositionMaskDataUrl(Object.values(positionsForLocation), w, h);
          } catch {
            // Lỗi tạo mask từ vị trí mới -- rơi về mask hệ cũ (có thể null), không chặn tạo video.
          }
        }
        // Gộp TẤT CẢ lượt tải ảnh (nhân vật #1, vật phẩm #1, từng nhân vật phụ, địa điểm) vào 1 lượt
        // Promise.all duy nhất thay vì 4 khối await tuần tự như trước — mỗi khối trước đây chờ khối
        // trước xong mới bắt đầu dù hoàn toàn độc lập với nhau, cộng dồn thời gian chờ (vd 4 khối x
        // ~2-3s = 8-12s+), khiến khách cảm thấy "tải ảnh lâu". Giờ chạy song song, tổng thời gian chỉ
        // còn bằng khối chậm nhất thay vì tổng cả 4 khối.
        const [characterImageUrlsResult, primaryItemReferenceUrlsResult, extraUploaded, locationReferenceUrlResult, locationReferenceMaskUrlResult] =
          await Promise.all([
          // Ảnh đã có URL thật (vd job dở dang được khôi phục) thì dùng thẳng, chỉ upload ảnh base64 mới.
          !reuseId
            ? Promise.all(images.map((img) => (img.startsWith("http") ? img : uploadOutfitSwapImage(img))))
            : Promise.resolve<string[]>([]),
          storyPrimaryItemReferences.length > 0
            ? Promise.all(storyPrimaryItemReferences.map((img) => (img.startsWith("http") ? img : uploadOutfitSwapImage(img))))
            : Promise.resolve<string[]>([]),
          // Job nhiều nhân vật — tải ảnh của từng nhân vật phụ (#2, #3, #4), gộp cùng nhân vật #1 thành
          // mảng "characters" gửi server. Mỗi nhân vật tự tải ảnh + vật phẩm SONG SONG (không tuần tự).
          hasMultipleCharacters
            ? Promise.all(
                storyExtraCharacters.map(async (slot) => {
                  const [slotImages, slotItemImages] = await Promise.all([
                    slot.reuseId
                      ? Promise.resolve<string[]>([])
                      : Promise.all(slot.images.map((img) => (img.startsWith("http") ? img : uploadOutfitSwapImage(img)))),
                    Promise.all(slot.itemImages.map((img) => (img.startsWith("http") ? img : uploadOutfitSwapImage(img)))),
                  ]);
                  return {
                    imageUrls: slotImages,
                    reuseCharacterId: slot.reuseId ?? undefined,
                    label: slot.label.trim() || undefined,
                    itemReferenceUrls: slotItemImages,
                    appearanceDescription:
                      !slot.reuseId && slot.inputMode === "text" ? slot.appearanceDescription.trim() || undefined : undefined,
                  };
                })
              )
            : Promise.resolve(undefined),
          // Ảnh Bối cảnh/Địa điểm (tuỳ chọn, dùng chung cho cả job) — tải lên nếu là ảnh mới (base64),
          // dùng thẳng nếu đã là URL thật (job khôi phục dở dang).
          storyLocationReference
            ? storyLocationReference.startsWith("http")
              ? Promise.resolve(storyLocationReference)
              : uploadOutfitSwapImage(storyLocationReference)
            : Promise.resolve(undefined),
          // Vị trí đứng chính xác (mask đen/trắng, xem storyLocationReferenceMaskUrl) — mirror đúng cách
          // tải ảnh Bối cảnh ở trên: dùng thẳng nếu đã là URL thật (job khôi phục dở dang), tải lên nếu
          // là data URL PNG vừa sinh ra ở trình duyệt.
          effectiveLocationMaskSource
            ? effectiveLocationMaskSource.startsWith("http")
              ? Promise.resolve(effectiveLocationMaskSource)
              : uploadOutfitSwapImage(effectiveLocationMaskSource)
            : Promise.resolve(undefined),
        ]);
        characterImageUrls = characterImageUrlsResult;
        primaryItemReferenceUrls = primaryItemReferenceUrlsResult;
        if (hasMultipleCharacters && extraUploaded) {
          characters = [
            {
              imageUrls: reuseId ? [] : characterImageUrls,
              reuseCharacterId: reuseId ?? undefined,
              skipCharacterCreation: !reuseId && storySkipCharacterCreation,
              label: storyPrimaryCharacterLabel.trim() || undefined,
              itemReferenceUrls: primaryItemReferenceUrls,
              appearanceDescription: usesAppearanceDescription ? storyCharacterAppearanceDescription.trim() : undefined,
            },
            ...extraUploaded,
          ];
        }
        locationReferenceUrl = locationReferenceUrlResult;
        locationReferenceMaskUrl = locationReferenceMaskUrlResult;
      } catch (err) {
        setStoryError(err instanceof Error ? err.message : "Không tải được ảnh lên, thử lại");
        setStoryRunning(false);
        setStoryStatusText(null);
        return;
      }
    }

    setStoryStatusText(reuseId ? "Đang chuẩn bị Character đã lưu..." : "AI đang kiểm tra ảnh nhân vật...");

    try {
      const res = await fetch("/api/story-video/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: user.id,
          miniAppId: app!.id,
          storyDescription: input.trim(),
          numScenes: resolvedNumScenes,
          characterImageUrls,
          imageModelKey: storyImageModelKey,
          videoModelKey: storyVideoModelKey,
          autoVideo: storyAutoVideo,
          aspectRatio: storyAspectRatio,
          resolutionKey: storyResolutionKey,
          // Luồng dùng bước "Tạo kịch bản" đã khoá thời lượng riêng từng cảnh qua preplannedActions —
          // bỏ qua dropdown phẳng cũ (đã ẩn khỏi UI cho đúng luồng này). Own-images/nhiều nhân vật/
          // chuyển động liên tục/frame-chain vẫn gửi bình thường (chưa nối kiến trúc kịch bản mới).
          durationKey: storyUsesScriptFlow ? undefined : storyDurationKey,
          modelChatKey: storyModelChatKey,
          reuseCharacterId: reuseId ?? undefined,
          skipCharacterCreation: !reuseId && storySkipCharacterCreation,
          genreKey: storyGenreKey !== "default" ? storyGenreKey : undefined,
          characters,
          locationReferenceUrl,
          locationReferenceMaskUrl,
          // Nhiều nhân vật, nhiều vị trí — chỉ có ý nghĩa khi job nhiều nhân vật (server tự bỏ qua khi
          // không phải nhánh đó). Dữ liệu thuần toạ độ, không cần upload — gửi thẳng trong JSON.
          locationReferenceMaskZones:
            hasMultipleCharacters && storyLocationMaskAssignments.length > 0
              ? storyLocationMaskAssignments.map((a) => ({
                  position: a.characterPosition,
                  xPct: a.rect.x,
                  yPct: a.rect.y,
                  wPct: a.rect.w,
                  hPct: a.rect.h,
                }))
              : undefined,
          itemReferenceUrls: primaryItemReferenceUrls,
          continuousMotion: storyContinuousMotion,
          frameChainMode: storyFrameChainMode,
          preplannedActions: storyUsesScriptFlow && !hasMultipleCharacters ? storyScriptActions : undefined,
          preplannedActionsMulti: storyUsesScriptFlow && hasMultipleCharacters ? storyScriptActions : undefined,
          characterAppearanceDescription: usesAppearanceDescription ? storyCharacterAppearanceDescription.trim() : undefined,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryRunning(false);
        setStoryStatusText(null);
        return;
      }

      window.dispatchEvent(new Event("balance-updated"));
      setStoryJobId(data.jobId);
      setStoryStatusText("Đang xử lý ảnh Character...");
      pollStoryVideoStatus(data.jobId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryRunning(false);
      setStoryStatusText(null);
    }
  }

  // Khách đã có sẵn ảnh cho từng phân cảnh — bỏ qua hoàn toàn bước Character + AI tạo ảnh, chỉ tốn
  // credit video. Agent tự viết mô tả chuyển động cho từng ảnh (gợi ý của khách chỉ là hỗ trợ thêm).
  async function handleRunStoryVideoWithOwnImages(forceAutoVideo?: boolean) {
    if (!user || !input.trim() || !storyVideoModelKey || storySceneImages.length < STORY_MIN_SCENES) return;
    setStoryActiveButton("video");
    setStoryRunning(true);
    setStoryResult(null);
    setStoryError(null);
    setStoryScenes(null);
    setStoryStatus(null);
    setStoryJobId(null);
    setStoryCharacterSheetUrl(null);
    setStoryCharacterSource(null);
    setStorySavedCharacterMsg(null);

    setStoryStatusText("Đang tải ảnh phân cảnh lên...");
    let sceneImageUrls: string[];
    try {
      // Ảnh đã là URL thật (vd đồng bộ từ 1 job trước qua storyScenes) thì dùng thẳng, không tải lại —
      // uploadOutfitSwapImage chỉ nhận đúng ảnh còn ở dạng base64 mới từ máy (chưa có URL thật).
      sceneImageUrls = await Promise.all(storySceneImages.map((img) => (img.startsWith("http") ? img : uploadOutfitSwapImage(img))));
    } catch (err) {
      setStoryError(err instanceof Error ? err.message : "Không tải được ảnh lên, thử lại");
      setStoryRunning(false);
      setStoryStatusText(null);
      return;
    }

    setStoryStatusText("Agent đang viết mô tả chuyển động cho từng ảnh...");

    try {
      const res = await fetch("/api/story-video/submit-own-scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: user.id,
          miniAppId: app!.id,
          storyDescription: input.trim(),
          sceneImages: sceneImageUrls.map((imageUrl, i) => ({ imageUrl, hint: storySceneHints[i]?.trim() || undefined })),
          videoModelKey: storyVideoModelKey,
          autoVideo: forceAutoVideo ?? storyAutoVideo,
          aspectRatio: storyAspectRatio,
          durationKey: storyDurationKey,
          modelChatKey: storyModelChatKey,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        setStoryRunning(false);
        setStoryStatusText(null);
        return;
      }

      window.dispatchEvent(new Event("balance-updated"));
      setStoryJobId(data.jobId);
      setStoryStatusText("Agent đang viết mô tả chuyển động cho từng ảnh...");
      pollStoryVideoStatus(data.jobId);
    } catch {
      setStoryError("Không kết nối được tới server");
      setStoryRunning(false);
      setStoryStatusText(null);
    }
  }

  // ----- Giao diện mới dạng "prompt bar" (xem D:\giao diên app\video1.jpg) -----
  // Lớp UI mới này KHÔNG xoá state/handler cũ ở trên (vẫn cần khi nối lại pipeline thật ở đợt sau) —
  // chỉ thêm state RIÊNG cho shell mới: ảnh tham chiếu đính kèm thẳng vào prompt (nút "+"/"@"), tab
  // hình ảnh/video, và modal chọn ảnh kiểu Higgsfield (xem components/reference-elements/ReferencePickerModal).
  const [promptMediaTab, setPromptMediaTab] = useState<"hinh-anh" | "video">("video");
  // SỬA (phản hồi thật user: nút "hình ảnh"/"video" bên thanh prompt của trang /3d-builder điều hướng
  // NGƯỢC lại trang này kèm ?tab=... — đọc query string 1 lần lúc mount để mở đúng tab khách vừa chọn
  // bên đó, thay vì luôn mặc định "video". Dùng window.location.search thuần (không useSearchParams)
  // để khỏi phải bọc thêm <Suspense> quanh cả trang — page.tsx hiện là Server Component, không có sẵn.
  useEffect(() => {
    const tab = new URLSearchParams(window.location.search).get("tab");
    if (tab === "hinh-anh" || tab === "video") setPromptMediaTab(tab);
  }, []);
  const [promptImages, setPromptImages] = useState<string[]>([]);
  // Loại + tên của ảnh gắn vào prompt khi ảnh đó đến từ kho tham chiếu (keyed theo url) — ảnh tải thô
  // ở tab "Tải lên" không có mặt trong map này (coi như không rõ loại). Dùng để biết ảnh nào là "địa
  // điểm" khi khách bấm phóng to, mở thêm khung "Chọn vị trí đứng" cho các nhân vật cũng đang gắn sẵn.
  // SỬA (phản hồi thật user: "ta quy định là @ mà" — nhãn dưới ảnh phải hiện ĐÚNG dạng @element_id
  // dùng để @mention trong prompt, không phải tên hiển thị có dấu — 2 thứ khác nhau, name có dấu
  // không khớp với @mention thật đã chèn vào ô prompt) — thêm elementId vào meta để hiện đúng "@slug".
  const [promptImageMeta, setPromptImageMeta] = useState<Record<string, { type: "character" | "location" | "prop"; name: string; elementId: string }>>(
    {}
  );
  // SỬA (phản hồi thật user: "khi khách nhập dữ liệu vào dự án là lưu luôn ... tránh tình trạng khi máy
  // hoạt động lại mở ra lại phải làm lại từ đầu" — máy tắt/khởi động lại giữa chừng lúc đang gõ prompt/
  // chọn ảnh/chọn model, TRƯỚC khi bấm "Tạo", mất hết phải gõ lại) — tự lưu "bản nháp" (prompt + ảnh +
  // model/tỉ lệ/độ phân giải đang chọn) vào localStorage trình duyệt, keyed theo ĐÚNG dự án đang mở —
  // không cần DB/server mới, localStorage sống sót qua cả việc tắt/khởi động lại máy (ghi xuống đĩa thật,
  // khác RAM). Khôi phục tự động khi mở lại đúng dự án đó.
  // Vị trí đứng của từng nhân vật trên 1 ảnh địa điểm cụ thể — keyed theo [locationUrl][characterUrl],
  // toạ độ chuẩn hoá 0..1 (x/y tính từ góc trên-trái ảnh). Cài 1 lần, dùng lại mọi lần sau khi cùng
  // ảnh địa điểm + nhân vật đó được gắn chung vào 1 prompt (xem mục 18-19 kế hoạch đã lưu memory).
  // SỬA (phản hồi thật user: "di chuyển được nhưng không xoay được") — thêm rotationY tuỳ chọn (radian,
  // quanh trục đứng), lưu cùng chỗ với x/y để không mất khi dựng lại mannequin 3D.
  // Khai báo TRƯỚC khối ProjectDraft bên dưới (dời lên từ chỗ cũ) vì buildCurrentDraft/useEffect đọc
  // biến này ngay trong dependency array -- phải có trước, không thì lỗi "used before initialization".
  const [locationPositions, setLocationPositions] = useState<Record<string, Record<string, { x: number; y: number; rotationY?: number }>>>({});

  type ProjectDraft = {
    input: string;
    promptImages: string[];
    promptImageMeta: Record<string, { type: "character" | "location" | "prop"; name: string; elementId: string }>;
    promptMediaTab: "hinh-anh" | "video";
    storyImageModelKey: string | null;
    storyVideoModelKey: string | null;
    storyAspectRatio: string;
    storyResolutionKey: string | null;
    // SỬA (phản hồi thật user: "anh đã đánh dấu vị trí rồi" nhưng ảnh tạo ra không đúng vị trí) --
    // locationPositions trước đây KHÔNG nằm trong draft, chỉ sống trong useState thuần -- mất trắng mỗi
    // khi tải lại trang/chuyển dự án rồi quay lại, trong khi phần còn lại của nháp (prompt, ảnh gắn) vẫn
    // còn nguyên -- khiến khách tưởng đã đánh dấu (nhớ đã làm, thấy prompt/ảnh vẫn còn) nhưng thực ra
    // toạ độ đã rơi mất từ lúc nào không hay. Giờ lưu kèm luôn, sống sót qua tải lại trang.
    locationPositions: Record<string, Record<string, { x: number; y: number; rotationY?: number }>>;
  };
  function draftStorageKey(projectId: number) {
    return `video-tu-y-tuong-draft-project-${projectId}`;
  }
  function buildCurrentDraft(): ProjectDraft {
    return {
      input,
      promptImages,
      promptImageMeta,
      promptMediaTab,
      storyImageModelKey,
      storyVideoModelKey,
      storyAspectRatio,
      storyResolutionKey,
      locationPositions,
    };
  }
  function saveDraftFor(projectId: number) {
    try {
      localStorage.setItem(draftStorageKey(projectId), JSON.stringify(buildCurrentDraft()));
    } catch {
      // localStorage đầy/bị chặn (chế độ ẩn danh...) -- bỏ qua, không chặn thao tác của khách vì 1 tính
      // năng phụ trợ (an toàn mất nháp vẫn tốt hơn crash cả trang).
    }
  }
  // Lưu định kỳ (debounce 500ms) mỗi khi bản nháp đổi, miễn đang ở trong 1 dự án — không lưu gì khi
  // đang ở workspace chung (activeProjectId=null), vì chưa rõ nháp đó "thuộc về" dự án nào.
  useEffect(() => {
    if (!activeProjectId) return;
    const timer = setTimeout(() => saveDraftFor(activeProjectId), 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId, input, promptImages, promptImageMeta, promptMediaTab, storyImageModelKey, storyVideoModelKey, storyAspectRatio, storyResolutionKey, locationPositions]);
  // Khôi phục bản nháp khi MỞ (chuyển sang) 1 dự án — chỉ khôi phục 1 LẦN cho mỗi dự án mỗi lần mở (nhờ
  // restoredProjectIdRef), không ghi đè liên tục lên những gì khách đang gõ tiếp sau khi đã khôi phục.
  const restoredProjectIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!activeProjectId || restoredProjectIdRef.current === activeProjectId) return;
    restoredProjectIdRef.current = activeProjectId;
    try {
      const raw = localStorage.getItem(draftStorageKey(activeProjectId));
      if (!raw) {
        // SỬA (phản hồi thật user: "tạo dự án mới thì prompt không được lưu dữ liệu của dự án cũ") --
        // dự án chưa từng có nháp (vừa tạo, hoặc chưa gõ gì bao giờ) trước đây bị bỏ qua hoàn toàn ở đây,
        // để nguyên input/promptImages/mention... còn lại từ dự án vừa rời đi (hoặc workspace chung) --
        // phải RESET VỀ RỖNG, không phải không làm gì.
        setInput("");
        setPromptImages([]);
        setPromptImageMeta({});
        setPromptMediaTab("video");
        setStoryImageModelKey(initialImageModelKey);
        setStoryVideoModelKey(initialVideoModelKey);
        setStoryAspectRatio("16:9");
        setStoryResolutionKey(initialResolutionKey);
        setLocationPositions({});
        return;
      }
      const draft = JSON.parse(raw) as Partial<ProjectDraft>;
      setInput(typeof draft.input === "string" ? draft.input : "");
      setPromptImages(Array.isArray(draft.promptImages) ? draft.promptImages : []);
      setPromptImageMeta(draft.promptImageMeta ?? {});
      setPromptMediaTab(draft.promptMediaTab ?? "video");
      setStoryImageModelKey(draft.storyImageModelKey !== undefined ? draft.storyImageModelKey : initialImageModelKey);
      setStoryVideoModelKey(draft.storyVideoModelKey !== undefined ? draft.storyVideoModelKey : initialVideoModelKey);
      setStoryAspectRatio(draft.storyAspectRatio ?? "16:9");
      setStoryResolutionKey(draft.storyResolutionKey !== undefined ? draft.storyResolutionKey : initialResolutionKey);
      setLocationPositions(draft.locationPositions ?? {});
    } catch {
      // nháp lỗi định dạng/hỏng -- reset về rỗng, khách gõ lại từ đầu cho đúng dự án đó, không crash trang
      // và không để sót dữ liệu dự án khác.
      setInput("");
      setPromptImages([]);
      setPromptImageMeta({});
      setPromptMediaTab("video");
      setStoryImageModelKey(initialImageModelKey);
      setStoryVideoModelKey(initialVideoModelKey);
      setStoryAspectRatio("16:9");
      setStoryResolutionKey(initialResolutionKey);
      setLocationPositions({});
    }
  }, [activeProjectId]);

  const [zoomedPromptImage, setZoomedPromptImage] = useState<string | null>(null);
  const [positionEditorActiveChar, setPositionEditorActiveChar] = useState<string | null>(null);
  // SỬA (phản hồi thật user: muốn kiểm chứng điểm 2D nào ứng điểm nào trong 3D mà không cần gắn hẳn 1
  // nhân vật thật) — chế độ "đánh dấu điểm test": bật lên thì bấm vào ảnh 2D thêm 1 chấm đỏ đánh số,
  // hiện cùng lúc cả bên 2D lẫn 3D (xem testPoints prop ở LocationPositionStage3D.tsx) — tạm thời trong
  // phiên làm việc, KHÔNG lưu DB, không liên quan gì tới nhân vật/vị trí thật.
  const [testMarkMode, setTestMarkMode] = useState(false);
  const [testPoints, setTestPoints] = useState<{ x: number; y: number }[]>([]);
  // Đổi ảnh đang xem (mở ảnh khác, hoặc đóng khung) thì xoá hết điểm test cũ — tránh chấm đỏ của ảnh A
  // lạc sang ảnh B.
  useEffect(() => {
    setTestPoints([]);
    setTestMarkMode(false);
  }, [zoomedPromptImage]);
  // Kết quả gọi Fal.ai (ước lượng độ sâu) cho từng ảnh địa điểm — keyed theo url, chỉ gọi 1 lần/ảnh
  // (cache lại ở đây), KHÔNG tự gọi lúc gắn ảnh — chỉ gọi khi khách chủ động bấm nút "Dựng khối 3D"
  // trong khung chọn vị trí (đã bàn kỹ: gọi sớm quá dễ tốn tiền cho ảnh khách chỉ gắn thử).
  const [locationBlockout, setLocationBlockout] = useState<
    Record<
      string,
      {
        status: "loading" | "done" | "error";
        depthImageUrl?: string | null;
        groundMaskUrl?: string | null;
        horizonY?: number;
        error?: string;
      }
    >
  >({});

  async function handleBuildLocationBlockout(imageUrl: string, force = false) {
    // force=true (dùng khi "Dựng lại", xem handleRebuildLocationBlockout) bỏ qua guard này -- state
    // locationBlockout vẫn còn giá trị cũ ("done") ngay sau setLocationBlockout xoá key do closure cũ
    // chưa re-render kịp, guard bình thường sẽ chặn nhầm lần gọi lại này.
    if (!force && (locationBlockout[imageUrl]?.status === "loading" || locationBlockout[imageUrl]?.status === "done")) return;
    setLocationBlockout((prev) => ({ ...prev, [imageUrl]: { status: "loading" } }));
    try {
      const res = await fetch("/api/story-video/location-blockout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Lỗi dựng khối 3D");
      setLocationBlockout((prev) => ({
        ...prev,
        [imageUrl]: {
          status: "done",
          depthImageUrl: data.depthImageUrl,
          groundMaskUrl: data.groundMaskUrl,
          horizonY: data.horizonY,
        },
      }));
    } catch (err) {
      setLocationBlockout((prev) => ({
        ...prev,
        [imageUrl]: { status: "error", error: err instanceof Error ? err.message : "Có lỗi xảy ra" },
      }));
    }
  }

  const [locationBlockoutRebuilding, setLocationBlockoutRebuilding] = useState(false);
  // SỬA (phản hồi thật user: "mở ra đã có sẵn, không xóa được để dựng lại") -- trước đây 1 khi đã có kết
  // quả (status "done", dù vừa tạo hay khôi phục từ DB) thì cả nút UI (disabled) và route POST (trả cache
  // ngay, không gọi lại AI) đều chặn hẳn việc dựng lại, chỉ xoá được qua Supabase SQL Editor thủ công --
  // giờ xoá cache trong DB (route DELETE) rồi gọi lại handleBuildLocationBlockout bình thường.
  async function handleRebuildLocationBlockout(imageUrl: string) {
    setLocationBlockoutRebuilding(true);
    try {
      await fetch(`/api/story-video/location-blockout?imageUrl=${encodeURIComponent(imageUrl)}`, { method: "DELETE" });
      setLocationBlockout((prev) => {
        const next = { ...prev };
        delete next[imageUrl];
        return next;
      });
      await handleBuildLocationBlockout(imageUrl, true);
    } finally {
      setLocationBlockoutRebuilding(false);
    }
  }

  // SỬA (phản hồi thật user: dữ liệu CÓ trong DB nhưng mở lại ảnh "không thấy" trên app — trước đây chỉ
  // lấy lại kết quả khi khách CHỦ ĐỘNG bấm nút "Dựng khối 3D" lần nữa, không tự hiện khi mở ảnh) — tự
  // động kiểm tra DB (GET, KHÔNG BAO GIỜ gọi AI — xem route) mỗi khi mở khung chọn vị trí cho 1 ảnh địa
  // điểm, để khối 3D đã tạo từ trước tự hiện lại ngay. An toàn chi phí: ảnh chưa từng tạo khối 3D thì
  // GET trả về rỗng, không tốn tiền gì — chỉ ảnh ĐÃ tạo rồi mới có gì để khôi phục.
  useEffect(() => {
    if (!user || !zoomedPromptImage) return;
    if (promptImageMeta[zoomedPromptImage]?.type !== "location") return;
    if (locationBlockout[zoomedPromptImage]) return; // đã có rồi (vừa tạo, hoặc đã khôi phục) -> khỏi gọi lại
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/story-video/location-blockout?imageUrl=${encodeURIComponent(zoomedPromptImage)}`);
        const data = await res.json();
        if (cancelled || !res.ok || !data.depthImageUrl) return;
        setLocationBlockout((prev) =>
          prev[zoomedPromptImage]
            ? prev
            : {
                ...prev,
                [zoomedPromptImage]: {
                  status: "done",
                  depthImageUrl: data.depthImageUrl,
                  groundMaskUrl: data.groundMaskUrl,
                  horizonY: data.horizonY,
                },
              }
        );
      } catch {
        // im lặng bỏ qua -- chỉ là bước khôi phục tự động, lỗi ở đây không chặn gì, khách vẫn bấm
        // "Dựng khối 3D" thủ công được như cũ.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomedPromptImage, user]);

  const POSITION_MARKER_COLORS = ["#10b981", "#0ea5e9", "#f59e0b", "#d946ef", "#ef4444"]; // tối đa 5 nhân vật, xem mục 18.4
  const [pickerModal, setPickerModal] = useState<{ defaultTab: "upload" | "reference" | "favorite"; forMention: boolean } | null>(null);
  const [createToast, setCreateToast] = useState<string | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);

  // SỬA (phản hồi thật user: "khối này là khối gì" chỉ vào khung rời "Đã dừng theo yêu cầu của bạn" khi
  // đang ở workspace chung, chưa mở dự án nào) — khối storyError rời trước đây chỉ ẩn khi isImageGalleryOverlay
  // (trong 1 dự án); ở workspace chung chưa có lưới ảnh nào để thay thế nên vẫn hiện khối to. Giờ bỏ hẳn
  // khối rời này trong MỌI trường hợp, thay bằng createToast (tự ẩn sau vài giây, giống cách các lỗi
  // validate khác đã dùng) -- không còn khung to chiếm chỗ, nhưng vẫn báo lỗi/hủy cho khách biết.
  useEffect(() => {
    if (!storyError) return;
    setCreateToast(storyError);
    const t = setTimeout(() => setCreateToast(null), 4500);
    return () => clearTimeout(t);
  }, [storyError]);

  // "Cài đặt camera" — bảng Máy ảnh/Thấu kính/Khẩu độ (xem ảnh tham khảo Higgsfield). Áp dụng CHUNG
  // cho cả video, giống cơ chế máy quay/ánh sáng trước đó: không cần cột DB mới, chỉ ghép guidance
  // text vào cuối storyDescription lúc submit. "Tự động" (null) = không ghép gì, giữ hành vi cũ.
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [promptCameraBody, setPromptCameraBody] = useState<string | null>(null);
  const [promptCameraLens, setPromptCameraLens] = useState<string | null>(null);
  const [promptCameraAperture, setPromptCameraAperture] = useState<string | null>(null);

  type CameraPreset = { key: string; label: string; guidance: string; icon: React.ReactNode };

  const CAMERA_BODY_PRESETS: CameraPreset[] = [
    {
      key: "phim-8mm",
      label: "Phim 8mm",
      guidance: "quay bằng máy phim 8mm cổ điển, hạt phim nhẹ, màu ám vàng hoài niệm",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="7" cy="8" r="3" />
          <circle cx="17" cy="8" r="3" />
          <path d="M9.5 10.5L12 16l2.5-5.5" />
          <rect x="9" y="16" width="6" height="4" rx="1" />
        </svg>
      ),
    },
    {
      key: "phim-35mm",
      label: "Phim 35mm",
      guidance:
        "quay bằng máy phim 35mm chuẩn điện ảnh, hạt phim tinh tế, màu sắc ấm tự nhiên, độ tương phản đặc trưng của phim nhựa — sắc nét và chuyên nghiệp hơn hẳn phim 8mm nghiệp dư",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <rect x="3" y="8" width="18" height="11" rx="2" />
          <path d="M8 8l1.5-3h5L16 8" />
          <circle cx="12" cy="13.5" r="3.5" />
          <circle cx="18" cy="10.5" r="0.8" fill="currentColor" stroke="none" />
        </svg>
      ),
    },
    {
      key: "may-quay-dv",
      label: "Máy quay DV",
      guidance: "quay bằng máy quay DV cầm tay kiểu thập niên 2000, chất lượng video thô mộc",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <rect x="3" y="9" width="11" height="8" rx="1.5" />
          <path d="M14 11.5l6-2.5v9l-6-2.5" />
          <rect x="6" y="6" width="5" height="3" rx="0.5" />
        </svg>
      ),
    },
    {
      key: "tu-dong",
      label: "Tự động",
      guidance: "",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <rect x="3" y="7" width="18" height="12" rx="2" />
          <circle cx="12" cy="13" r="3.5" />
          <path d="M8 7l1.2-2h5.6L16 7" />
        </svg>
      ),
    },
  ];

  const CAMERA_LENS_PRESETS: CameraPreset[] = [
    {
      key: "sach-se-sac-net",
      label: "Sạch sẽ và sắc nét",
      guidance: "ống kính sạch sắc nét, chi tiết rõ ràng, không méo mó",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" />
          <path d="M9 4l1-1.5M15 4l-1-1.5" />
        </svg>
      ),
    },
    {
      key: "bien-dang",
      label: "Biến dạng",
      guidance: "ống kính fisheye biến dạng nhẹ ở rìa khung hình",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" />
          <path d="M6 9c3 2 9 2 12 0M6 15c3-2 9-2 12 0" />
        </svg>
      ),
    },
    {
      key: "halation-vintage",
      label: "Halation Vintage",
      guidance: "ống kính cổ điển có quầng sáng (halation) quanh nguồn sáng, cảm giác retro",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" strokeDasharray="2 2" />
          <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" opacity="0.5" />
        </svg>
      ),
    },
    {
      key: "tu-dong",
      label: "Tự động",
      guidance: "",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" />
        </svg>
      ),
    },
  ];

  const CAMERA_APERTURE_PRESETS: CameraPreset[] = [
    {
      key: "f1-4",
      label: "f/1.4 Mở tối đa",
      guidance: "khẩu độ mở tối đa f/1.4, hậu cảnh xoá mờ sâu (bokeh mạnh)",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="6.5" fill="currentColor" opacity="0.35" stroke="none" />
        </svg>
      ),
    },
    {
      key: "f4-vua-phai",
      label: "f/4 Vừa phải",
      guidance: "khẩu độ vừa phải f/4, hậu cảnh hơi mờ, chủ thể vẫn nổi bật",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" fill="currentColor" opacity="0.35" stroke="none" />
        </svg>
      ),
    },
    {
      key: "f11-lay-net-sau",
      label: "f/11 Lấy nét sâu",
      guidance: "khẩu độ khép nhỏ f/11, lấy nét sâu, toàn cảnh đều rõ nét",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
        </svg>
      ),
    },
    {
      key: "tu-dong",
      label: "Tự động",
      guidance: "",
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-7 w-7">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 6v3M12 15v3M6 12h3M15 12h3" />
        </svg>
      ),
    },
  ];

  const selectedCameraLabels = [
    CAMERA_BODY_PRESETS.find((p) => p.key === promptCameraBody)?.label,
    CAMERA_LENS_PRESETS.find((p) => p.key === promptCameraLens)?.label,
    CAMERA_APERTURE_PRESETS.find((p) => p.key === promptCameraAperture)?.label,
  ].filter((l): l is string => !!l);

  // "Cài đặt màu" — cùng cơ chế preset-chung-cho-cả-video như camera: không làm phần editor đầy đủ
  // của Higgsfield (tạo bảng màu từ ảnh/bánh xe màu tuỳ chỉnh, lưu bảng màu riêng) — chỉ chọn 1 trong
  // các preset màu có sẵn, ghép guidance vào storyDescription lúc submit, không cần DB mới.
  const [colorModalOpen, setColorModalOpen] = useState(false);
  const [promptColorPalette, setPromptColorPalette] = useState<string | null>(null);

  type ColorPreset = { key: string; label: string; guidance: string; swatches: string[] };

  const COLOR_PALETTE_PRESETS: ColorPreset[] = [
    {
      key: "am-ap-hoai-co",
      label: "Ấm áp hoài cổ",
      guidance: "tông màu ấm áp hoài cổ, cam-vàng chủ đạo, cảm giác hoài niệm",
      swatches: ["#D97A3D", "#E8B45C", "#8B4A2B"],
    },
    {
      key: "lanh-dien-anh",
      label: "Lạnh điện ảnh",
      guidance: "tông màu lạnh điện ảnh, xanh dương-xanh lục (teal-orange) chuyên nghiệp",
      swatches: ["#2A6F7A", "#1B3A4B", "#4FA3B0"],
    },
    {
      key: "den-trang-co-dien",
      label: "Đen trắng cổ điển",
      guidance: "hình ảnh đen trắng cổ điển, tương phản rõ, không màu",
      swatches: ["#1a1a1a", "#808080", "#e5e5e5"],
    },
    {
      key: "pastel-nhe-nhang",
      label: "Pastel nhẹ nhàng",
      guidance: "tông màu pastel nhẹ nhàng, sáng dịu, bão hoà thấp",
      swatches: ["#F2C6C6", "#C6E2F2", "#D6C6F2"],
    },
    {
      key: "ruc-ro-tuong-phan",
      label: "Rực rỡ tương phản cao",
      guidance: "màu sắc rực rỡ, bão hoà cao, tương phản mạnh, nổi bật",
      swatches: ["#E8294B", "#2BD4C4", "#F2C12E"],
    },
  ];

  // "Cài đặt ánh sáng" — bảng 3D thật (quả cầu + đèn kéo-thả được, có thể nhiều đèn), xem
  // components/story-video/LightSphereModal.tsx.
  const [lightModalOpen, setLightModalOpen] = useState(false);
  const [promptLights, setPromptLights] = useState<LightSettings[] | null>(null);

  // Chèn "@element_id " vào đúng vị trí con trỏ trong ô "viết prompt" — mục 8 trong spec (gõ "@" chèn
  // thẳng @mention, không chỉ chọn ảnh rời).
  // SỬA (phản hồi thật user: chọn 2 nhân vật nhưng prompt chỉ còn đúng 1 @mention, mention đầu bị mất)
  // — trước đây đọc thẳng state `input` từ closure của hàm này để ghép chuỗi mới. Nếu lần chèn thứ 2
  // xảy ra trước khi React kịp re-render sau lần chèn thứ 1 (component cha re-render + truyền lại props
  // mới cho modal picker không đồng bộ tức thì với mỗi click), lần 2 đọc phải `input` CŨ (chưa có
  // mention đầu), setInput ghi đè mất luôn — đúng hiện tượng "chỉ còn 1 mention". Sửa triệt để: dùng
  // functional update `setInput(prev => ...)` (luôn đọc đúng giá trị MỚI NHẤT tại thời điểm thực thi,
  // không phụ thuộc closure cũ) + lấy vị trí con trỏ/nội dung gốc từ chính `el.value` (DOM thật) thay vì
  // state `input` React cho phần cắt chuỗi, loại bỏ hoàn toàn khả năng lệch dữ liệu giữa 2 nguồn.
  function insertMentionAtCursor(elementId: string) {
    const el = promptTextareaRef.current;
    const mentionText = `@${elementId} `;
    if (!el) {
      setInput((prev) => `${prev}${mentionText}`);
      return;
    }
    const currentValue = el.value;
    const start = el.selectionStart ?? currentValue.length;
    const end = el.selectionEnd ?? currentValue.length;
    const next = `${currentValue.slice(0, start)}${mentionText}${currentValue.slice(end)}`;
    setInput(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + mentionText.length;
      el.setSelectionRange(pos, pos);
    });
  }

  // SỬA (phản hồi thật user: "khi xóa ảnh chữ phải mất" — bấm ✕ trên 1 chip chỉ xoá khỏi promptImages
  // trước đây, @mention tương ứng vẫn còn sót lại trong ô prompt) — xoá đồng thời cả chip LẪN đúng
  // "@element_id " của nó trong input (nếu chip đó đến từ kho tham chiếu, có elementId — ảnh tải thô
  // không có mention gì để xoá). Dùng regex xoá CHÍNH XÁC "@id " (kèm 1 khoảng trắng theo sau, đúng
  // định dạng insertMentionAtCursor luôn chèn) để không xoá nhầm phần câu chữ khác trùng tên.
  function removePromptImage(url: string, index: number) {
    setPromptImages((prev) => prev.filter((_, idx) => idx !== index));
    const elementId = promptImageMeta[url]?.elementId;
    setPromptImageMeta((prev) => {
      const next = { ...prev };
      delete next[url];
      return next;
    });
    if (elementId) {
      setInput((prev) => prev.replace(new RegExp(`@${elementId}\\s?`), ""));
    }
  }

  // Quét "@element_id" trong prompt (mirror extractMentionedElementIds ở lib/reference-elements.ts —
  // không import thẳng module đó vì nó kéo theo getSupabaseAdmin/service-role key vào bundle client,
  // dù hàm này không gọi tới, không nên đưa code server-only vào "use client").
  function extractMentionedElementIdsClient(text: string): string[] {
    const matches = text.match(/@([a-z0-9_]+)/g) ?? [];
    return Array.from(new Set(matches.map((m) => m.slice(1))));
  }

  // Nút "tạo" trong prompt bar mới (xem video1.jpg) — submit THẬT 1 job story-video, đơn giản hơn
  // handleRunStoryVideo cũ (không qua các bước Character/kịch bản riêng, đi thẳng "autoVideo"): đọc
  // @mention trong prompt -> tra kho tham chiếu (/api/reference-elements) -> gộp thành
  // characterImageUrls/characters/locationReferenceUrl/itemReferenceUrls -> submit.
  // quickImage=true ứng với nút "Tạo" tab "hình ảnh" (gọi qua handlePromptImageCreate bên dưới) — dùng
  // chung TOÀN BỘ logic bên dưới (Character/chia cảnh/ảnh phân cảnh, đã chứng minh chạy đúng ở tab
  // "video"), chỉ khác: ép numScenes=1, không cần chọn model video, và job dừng hẳn ở "images_ready"
  // (storyQuickImageMode điều khiển khối JSX ẩn nút "Tạo video" — xem phần hiện images_ready bên dưới).
  async function handlePromptCreate(opts?: { quickImage?: boolean }) {
    const quickImage = opts?.quickImage === true;
    if (!user) {
      setCreateToast(quickImage ? "Vui lòng đăng nhập trước khi tạo ảnh" : "Vui lòng đăng nhập trước khi tạo video");
      setTimeout(() => setCreateToast(null), 3500);
      router.push("/login");
      return;
    }
    if (!app) return;
    const rawText = input.trim();
    if (!rawText) {
      setCreateToast("Nhập prompt trước đã");
      setTimeout(() => setCreateToast(null), 3500);
      return;
    }
    if (!quickImage && !storyVideoModelKey) {
      setCreateToast("Chưa chọn model video");
      setTimeout(() => setCreateToast(null), 3500);
      return;
    }

    storyCancelledRef.current = false;
    setStoryQuickImageMode(quickImage);
    setStoryRunning(true);
    setStoryResult(null);
    setStoryError(null);
    setStoryJobId(null);
    setStoryStatus(null);
    setStoryStatusText("Đang chuẩn bị...");
    // Chỉ áp dụng cho tab "hình ảnh" (lưới dự án) -- tab "video" không dùng lưới này.
    if (quickImage && activeProjectId) setOptimisticPendingTile(true);

    try {
      // 1) Tra các @mention trong prompt tới đúng element trong kho tham chiếu của khách.
      // SỬA (phản hồi thật user: "1 nhân vật đã có ảnh character vẫn tạo ảnh character" — gắn ảnh nhân
      // vật từ kho tham chiếu qua nút "+"/picker KHÔNG tự chèn @mention vào ô prompt nữa (đổi trước đó,
      // phải bấm thêm vào nhãn "@id" dưới ảnh mới chèn) — nên nếu khách chỉ gắn ảnh mà QUÊN bấm nhãn đó,
      // mentionedIds rỗng, characterElements rỗng theo, rơi thẳng vào nhánh "ảnh tải rời" bên dưới — mất
      // hẳn cơ chế cache sheet dù ảnh ĐÃ gắn đúng từ thư viện. Giờ lấy THÊM elementId từ promptImageMeta
      // của mọi ảnh đã gắn (không cần có mặt trong câu chữ), gộp với mentionedIds — gắn ảnh là đủ để
      // nhận diện đúng element, không bắt buộc phải bấm thêm bước chèn @mention nữa.
      const mentionedIds = extractMentionedElementIdsClient(rawText);
      const attachedElementIds = promptImages
        .map((url) => promptImageMeta[url]?.elementId)
        .filter((id): id is string => !!id);
      const relevantElementIds = Array.from(new Set([...mentionedIds, ...attachedElementIds]));
      let elements: ReferenceElement[] = [];
      if (relevantElementIds.length > 0) {
        const res = await fetch("/api/reference-elements");
        const data = await res.json();
        if (res.ok && Array.isArray(data.elements)) elements = data.elements;
      }
      const mentionedElements = elements.filter((el) => relevantElementIds.includes(el.element_id));
      const characterElements = mentionedElements.filter((el) => el.type === "character");
      const locationElements = mentionedElements.filter((el) => el.type === "location");
      const propElements = mentionedElements.filter((el) => el.type === "prop");

      // 2) Thay "@id" bằng tên thật (vd "@lan đi dạo" -> "Lan đi dạo") để câu vẫn đọc tự nhiên cho
      // Agent — @id không khớp element nào thì giữ nguyên nguyên văn (không chặn/crash).
      const foundById = new Map(mentionedElements.map((el) => [el.element_id, el]));
      const mentionStrippedText = rawText.replace(/@([a-z0-9_]+)/g, (full, id) => {
        const el = foundById.get(id);
        return el ? el.name : full;
      });
      // Gắn thêm chỉ dẫn máy ảnh/thấu kính/khẩu độ (nếu khách chọn ở modal "cài đặt camera") vào CUỐI
      // câu truyện — Agent chia cảnh đọc nguyên văn storyDescription nên chỉ cần ghép câu, không cần
      // cột DB riêng.
      const cameraNotes = [
        CAMERA_BODY_PRESETS.find((p) => p.key === promptCameraBody)?.guidance,
        CAMERA_LENS_PRESETS.find((p) => p.key === promptCameraLens)?.guidance,
        CAMERA_APERTURE_PRESETS.find((p) => p.key === promptCameraAperture)?.guidance,
      ].filter((n): n is string => !!n);
      const colorNote = COLOR_PALETTE_PRESETS.find((p) => p.key === promptColorPalette)?.guidance;
      let storyDescription = mentionStrippedText;
      if (cameraNotes.length > 0) storyDescription += `\n\n(Phong cách máy quay: ${cameraNotes.join(", ")}.)`;
      if (colorNote) storyDescription += `\n\n(Phong cách màu sắc: ${colorNote}.)`;
      if (promptLights && promptLights.length > 0) {
        const lightDescs = promptLights.map((l, i) => {
          const dirLabel = nearestLightQuickPosition(l.azimuth, l.elevation).label;
          const prefix = promptLights.length > 1 ? `Đèn ${i + 1}: ` : "";
          return `${prefix}hướng ${dirLabel.toLowerCase()}, độ sáng ${l.brightness}%, màu ${l.color}, độ lan toả ${l.spread}%`;
        });
        storyDescription += `\n\n(Ánh sáng: ${lightDescs.join("; ")}.)`;
      }

      // 3) Upload ảnh "+"-tải thêm trong session này (còn đang là data URL, chưa có URL thật).
      const uploadedPromptImages = await Promise.all(
        promptImages.map((img) => (img.startsWith("http") ? Promise.resolve(img) : uploadOutfitSwapImage(img)))
      );

      // 4) Gộp ảnh nhân vật — luồng 1 nhân vật (0 hoặc 1 @mention character) hay nhiều nhân vật (2+).
      const MAX_CHARACTER_IMAGES_CLIENT = 20; // đúng MAX_CHARACTER_IMAGES ở lib/story-video.ts
      let characterImageUrls: string[] = [];
      let characters:
        | { imageUrls: string[]; label?: string; itemReferenceUrls?: string[] }[]
        | undefined;

      // SỬA (phản hồi thật user: "đã có ảnh character rồi vẫn tạo lại") — element @mention đã có sẵn
      // 1 sheet từ lần tạo trước (character_sheet_url, xem migration-reference-element-character-
      // sheet-cache.sql) thì dùng thẳng, không gửi ảnh thô + không tạo mới; chưa có thì gửi kèm id của
      // element để backend ghi ngược sheet vừa tạo xong về lại nó (applyCharacterStageResult). Chỉ áp
      // dụng nhánh ĐÚNG 1 nhân vật -- nhánh nhiều nhân vật (characters[]) chưa có cache này.
      let existingCharacterSheetUrl: string | undefined;
      let characterReferenceElementId: number | undefined;
      // Đi kèm existingCharacterSheetUrl (nếu element có cache, xem
      // migration-reference-element-angle-coverage.sql) -- cho backend gửi đúng ảnh góc cần cho mỗi
      // cảnh thay vì luôn fallback gửi cả sheetUrl (xem chú thích ở existingCharacterSheetUrl,
      // submitStoryVideoJob).
      let existingCharacterAngleUrls: Record<string, string> | undefined;

      if (characterElements.length >= 2) {
        // 2+ nhân vật -> luồng nhiều nhân vật, mỗi người 1 entry riêng. Ảnh "+" tải rời gộp hết vào
        // nhân vật ĐẦU TIÊN được mention (không rõ thuộc về ai nếu chia đều, gán vậy dễ hiểu hơn).
        characters = characterElements.map((el, i) => ({
          imageUrls: (i === 0 ? [...el.image_urls, ...uploadedPromptImages] : el.image_urls).slice(0, MAX_CHARACTER_IMAGES_CLIENT),
          label: el.name,
        }));
      } else if (characterElements.length === 1) {
        if (characterElements[0].character_sheet_url) {
          existingCharacterSheetUrl = characterElements[0].character_sheet_url;
          existingCharacterAngleUrls = characterElements[0].character_angle_urls ?? undefined;
          characterImageUrls = [existingCharacterSheetUrl];
        } else {
          characterReferenceElementId = characterElements[0].id;
          characterImageUrls = [...characterElements[0].image_urls, ...uploadedPromptImages].slice(0, MAX_CHARACTER_IMAGES_CLIENT);
        }
      } else {
        // Không @mention nhân vật nào -> coi ảnh "+" tải rời là ảnh nhân vật (luồng cũ "tải ảnh trực
        // tiếp"), có thể rỗng (job không cần nhân vật).
        characterImageUrls = uploadedPromptImages;
      }

      if (characterElements.length < 2 && characterImageUrls.length === 0) {
        setCreateToast("Cần ít nhất 1 ảnh nhân vật — tải ảnh hoặc @ mention 1 nhân vật đã lưu");
        setTimeout(() => setCreateToast(null), 4000);
        setStoryRunning(false);
        setStoryStatusText(null);
        return;
      }

      // 5) Địa điểm — chỉ hỗ trợ 1 địa điểm/job (backend chỉ nhận locationReferenceUrl đơn); @mention
      // nhiều hơn 1 địa điểm thì chỉ lấy cái đầu tiên, bỏ qua các cái sau.
      const locationReferenceUrl = locationElements[0]?.image_urls[0] || undefined;

      // SỬA (phản hồi thật user: gộp 2 tab về chung handlePromptCreate làm RỚT MẤT tính năng "Chọn vị
      // trí đứng" 3D -- trước đây CHỈ đúng 1 chỗ nối locationPositions -> mask thật là
      // handlePromptImageCreate cũ (đã xoá, dùng lib/prompt-image.ts), hàm handlePromptCreate này chưa
      // từng có logic đó, hàm có logic tương tự (handleRunStoryVideo) lại là code CHẾT không ai gọi.
      // locationPositions key bằng chính URL ảnh trong promptImages (xem isLocationEditor/zoomedPromptImage
      // ở khối JSX modal 3D) -- trùng đúng locationReferenceUrl khi ảnh đó đến từ cùng 1 element được
      // mention (ReferencePickerModal gắn thẳng el.image_urls[0] vào promptImages lúc chọn). mask đen/
      // trắng chỉ thật sự có tác dụng với model fal-ai/gpt-image-2/edit (xem hasLocationMask trong
      // lib/story-video.ts, submitSceneImageForRow) -- model khác server tự bỏ qua, không cần lọc ở đây.
      let locationReferenceMaskUrl: string | undefined;
      // SỬA (phản hồi thật user: vị trí vẫn lệch dù mask gửi đúng -- model tuân thủ "giữ nguyên vùng
      // đen" tốt hơn hẳn "đặt đúng vùng trắng") -- gửi kèm THÊM 1 mô tả bằng CHỮ (trái/phải/giữa,
      // trên/dưới) của đúng vùng trắng đó, dùng chung describeMaskZonePosition đã có sẵn cho nhánh
      // nhiều nhân vật -- chỉ dẫn chữ thường được model tuân thủ chắc hơn vùng không gian thuần tuý.
      let locationReferenceMaskZones: { position: number; xPct: number; yPct: number; wPct: number; hPct: number }[] | undefined;
      if (locationReferenceUrl) {
        const positionsForLocation = locationPositions[locationReferenceUrl];
        console.log("[handlePromptCreate] locationReferenceUrl:", locationReferenceUrl, "locationPositions keys:", Object.keys(locationPositions), "positionsForLocation:", positionsForLocation);
        if (positionsForLocation && Object.keys(positionsForLocation).length > 0) {
          try {
            const { w, h } = await loadImageNaturalSize(locationReferenceUrl);
            const maskDataUrl = generatePositionMaskDataUrl(Object.values(positionsForLocation), w, h);
            locationReferenceMaskUrl = await uploadOutfitSwapImage(maskDataUrl);
            const firstPos = Object.values(positionsForLocation)[0];
            locationReferenceMaskZones = [
              {
                position: 0,
                xPct: Math.max(0, Math.min(1 - PLACEMENT_BOX_W, firstPos.x - PLACEMENT_BOX_W / 2)),
                yPct: Math.max(0, Math.min(1 - PLACEMENT_BOX_H, firstPos.y - PLACEMENT_BOX_H)),
                wPct: PLACEMENT_BOX_W,
                hPct: PLACEMENT_BOX_H,
              },
            ];
            console.log("[handlePromptCreate] Mask tao thanh cong:", locationReferenceMaskUrl, "zone:", locationReferenceMaskZones);
          } catch (maskErr) {
            console.error("[handlePromptCreate] Loi tao/tai mask:", maskErr);
          }
        }
      }

      // 6) Vật phẩm — tối đa 3 (MAX_ITEM_REFERENCES).
      const itemReferenceUrls = propElements
        .map((el) => el.image_urls[0])
        .filter((u): u is string => !!u)
        .slice(0, 3);

      // 7) Model ảnh — không có dropdown riêng ở prompt bar mới, mặc định model đầu tiên trong catalog,
      // ưu tiên model hỗ trợ multi_image nếu job có >1 ảnh tham chiếu gộp lại (nhân vật/địa điểm/vật
      // phẩm) — mirror đúng điều kiện ở effect multi_image phía trên (storyExtraCharacters.length===0...).
      const combinedReferenceCount =
        (characters ? characters.length : characterImageUrls.length > 0 ? 1 : 0) +
        (locationReferenceUrl ? 1 : 0) +
        itemReferenceUrls.length;
      let imageModelKey = storyImageModelKey ?? storyImageModels[0]?.key ?? undefined;
      if ((characters || combinedReferenceCount > 1) && imageModelKey) {
        const current = storyImageModels.find((m) => m.key === imageModelKey);
        if (!current?.multi_image) {
          const fallback = storyImageModels.find((m) => m.multi_image);
          if (fallback) imageModelKey = fallback.key;
        }
      }

      // 8) Số cảnh — tab "hình ảnh" luôn ép đúng 1 (1 câu -> 1 ảnh, không chia cảnh); tab "video" để
      // Agent tự gợi ý theo nội dung truyện đã bỏ @mention, mặc định 3 nếu gợi ý lỗi.
      let resolvedNumScenes = 1;
      if (!quickImage) {
        setStoryStatusText("Đang tính số phân cảnh...");
        const suggested = await fetchSuggestedSceneCount();
        resolvedNumScenes = suggested ?? 3;
      }

      // 9) Submit job thật.
      // SỬA (phản hồi thật user: "không cho ảnh phân cảnh hiện tại đây" — xoá hẳn bước dừng xem trước
      // ảnh phân cảnh cho tab "video") — bối cảnh đã ổn định hơn nhiều (GPT Image 2 Edit/Nano Banana ra
      // đúng bối cảnh thật) nên không cần bước dừng thủ công nữa, tab "video" quay lại chạy 1 mạch tới
      // video như luồng gốc. Tab "hình ảnh" (quickImage) vẫn PHẢI dừng ở "images_ready" vì đó là kết quả
      // CUỐI của tab đó (không có bước video tiếp theo) — autoVideo chỉ true khi KHÔNG phải quickImage.
      setStoryStatusText("Đang gửi yêu cầu tạo video...");
      const res = await fetch("/api/story-video/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: user.id,
          miniAppId: app.id,
          storyDescription,
          numScenes: resolvedNumScenes,
          characterImageUrls,
          characters,
          imageModelKey,
          videoModelKey: storyVideoModelKey,
          autoVideo: !quickImage,
          aspectRatio: storyAspectRatio,
          resolutionKey: storyResolutionKey,
          durationKey: storyDurationKey,
          locationReferenceUrl,
          locationReferenceMaskUrl,
          locationReferenceMaskZones,
          itemReferenceUrls: itemReferenceUrls.length > 0 ? itemReferenceUrls : undefined,
          existingCharacterSheetUrl,
          characterReferenceElementId,
          existingCharacterAngleUrls,
          // SỬA (phản hồi thật user: gắn đúng vào "Dự án" ở panel nhanh) — contentProjectId là cột MỚI,
          // riêng (xem migration-story-video-jobs-content-project-link.sql), không đụng cột project_id
          // cũ (đã thuộc hệ thống "video nhiều chương" vừa xoá). Gửi cho CẢ 2 tab khi đang trong 1 dự án.
          contentProjectId: activeProjectId ?? undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStoryError(data.error ?? "Có lỗi xảy ra");
        // SỬA (phản hồi thật user: "xóa khối này đi" -- khối storyError rời bị ẩn khi isImageGalleryOverlay,
        // xem điều kiện hiện khối phía dưới) -- lỗi loại này xảy ra SAU khi fetch xong nhưng TRƯỚC khi có
        // job (server validate fail, chưa insert) nên không có ô lưới nào để báo lỗi; dùng createToast
        // (tự ẩn sau vài giây) làm kênh thay thế, tránh lỗi bị nuốt im lặng hoàn toàn.
        if (isImageGalleryOverlay) {
          setCreateToast(data.error ?? "Có lỗi xảy ra");
          setTimeout(() => setCreateToast(null), 4500);
        }
        setStoryRunning(false);
        setStoryStatusText(null);
        setOptimisticPendingTile(false);
        return;
      }

      window.dispatchEvent(new Event("balance-updated"));
      // Job thật đã có ID (đã insert xong phía server) -- gỡ ô lạc quan ngay, loadProjectJobs() fetch
      // lại sẽ lấy đúng ô thật thay vào, không cần đợi gỡ (tránh hiện trùng 2 ô "đang tạo").
      setOptimisticPendingTile(false);
      if (activeProjectId) loadProjectJobs();
      if (storyCancelledRef.current) {
        // Khách đã bấm "Hủy" trong lúc request này còn đang chạy dở (xem storyCancelledRef) -- job vừa
        // insert xong phía server, báo hủy ngay cho đúng job đó, không khôi phục lại trạng thái "đang
        // tạo" nữa (trước đây rơi thẳng xuống dưới, tự ý resume khiến app trông như bị kẹt sau khi hủy).
        fetch("/api/story-video/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: data.jobId }),
        }).catch(() => {});
        return;
      }
      setStoryJobId(data.jobId);
      setStoryStatusText("Đang xử lý ảnh Character...");
      pollStoryVideoStatus(data.jobId);
    } catch (err) {
      setStoryError(err instanceof Error ? err.message : "Không kết nối được tới server");
      setStoryRunning(false);
      setStoryStatusText(null);
      setOptimisticPendingTile(false);
    }
  }

  // Nút "tạo" ở tab "hình ảnh" — giờ CHỈ còn là lớp mỏng gọi lại handlePromptCreate với quickImage=true,
  // dùng chung đúng 1 pipeline (Character/chia cảnh/ảnh phân cảnh, lib/story-video.ts) với tab "video",
  // thay vì pipeline riêng yếu hơn trước đây (lib/prompt-image.ts, vẫn giữ nguyên để đọc dữ liệu cũ cho
  // gallery "Dự án", không còn job mới nào ghi vào đó).
  async function handlePromptImageCreate() {
    await handlePromptCreate({ quickImage: true });
  }

  // 1 ô ảnh trong lưới "Dự án" — tách ra dùng chung cho 2 biến thể hiển thị (lưới 8 cột giới hạn chiều
  // cao cũ, và lưới 4 cột làm NỀN cuộn độc lập mới cho riêng tab "hình ảnh", xem renderProjectGallery).
  // SỬA (phản hồi thật user: "cho ảnh full khối" — ô trống thực ra ĐÃ hiện, chỉ là viền border-zinc-700
  // trùng y hệt màu nền <main> (bg-zinc-700) nên gần như vô hình, trông như không có gì) — đổi màu viền
  // sáng hơn hẳn nền (zinc-500) + thêm nền mờ (bg-zinc-800/40) để thật sự phân biệt được với nền trang.
  // SỬA (phản hồi thật user: "2 hàng vẫn không bằng nhau" — đã TỰ kiểm chứng bằng tài khoản test +
  // javascript_tool đo getBoundingClientRect thật trên DOM, không đoán nữa) — tìm ra nguyên nhân thật:
  // "aspect-square" (aspect-ratio:1) GHI ĐÈ lên grid-rows-2 bất kể track đã định nghĩa rõ hay chưa, vì
  // cột (chiều ngang) trong CSS Grid luôn có kích thước định rõ trước, nên theo đúng spec, trình duyệt
  // tính chiều cao ô = chiều rộng cột / tỉ lệ, THAY VÌ "stretch" theo track hàng — bất kể track hàng có
  // minmax(0,1fr) hay không. Đã đo thực tế: CÓ aspect-square → 2 hàng cao 218px cố định (bằng chiều
  // rộng cột) dù khung cao 600px hay 900px; BỎ aspect-square → 2 hàng cao 414px mỗi hàng (đúng = nửa
  // khung 832px, khớp chính xác). `short` = true khi dùng trong lưới overlay grid-rows-2 (bỏ hẳn
  // aspect-square, chỉ còn h-full theo track hàng thật); false/undefined (mặc định) giữ aspect-square
  // như cũ cho lưới 8 cột tab "video" (vốn cố ý định kích thước theo chiều rộng, vẫn đúng ý ở đó).
  // SỬA (phản hồi thật user: "ảnh phân cảnh bị thiếu mặt và chân" rồi "anh thấy em chia vậy 2 hàng
  // không đều nhau" khi thử masonry — chốt lại: "chỉ cần em phân chia hàng cột cho đúng đã" (ưu tiên
  // hàng/cột đều nhau, AI chuyển tỉ lệ ảnh để sau) — quay lại lưới đều grid-rows-2 + h-full (đã kiểm
  // chứng hoạt động đúng, xem comment phía trên), nhưng đổi `object-cover` -> `object-contain` để ảnh
  // sai tỉ lệ (ảnh cũ) được thu nhỏ vừa khung thay vì bị cắt mặt/chân — khoảng trống dư (nếu có) tự động
  // lộ ra màu nền tối bg-zinc-900 sẵn có của ô, giống kiểu letterbox Netflix/YouTube, không phải viền
  // đen trống trơn phá layout.
  function renderEmptyProjectTile(key: string, short?: boolean) {
    return (
      <div
        key={key}
        className={`${short ? "h-full" : "aspect-square"} rounded-xl border border-dashed border-zinc-500 bg-zinc-800/40`}
      />
    );
  }

  function renderProjectJobTile(job: ProjectJobItem, short?: boolean) {
    return (
      <div
        key={job.id}
        className={`group relative ${short ? "h-full" : "aspect-square"} overflow-hidden rounded-xl border border-zinc-600 bg-zinc-900`}
      >
        {job.status === "done" && job.outputUrl ? (
          <button type="button" onClick={() => setStoryQuickZoomUrl(job.outputUrl)} className="block h-full w-full" title={job.prompt}>
            {/* SỬA (phản hồi thật user: "tải ảnh đã tạo chậm") — đo thật: ảnh Fal.ai trả về cỡ 1376x768,
                1.7-1.8MB/ảnh (PNG), hiển thị trong ô lưới nhỏ -- <img> trước đây tải NGUYÊN FILE GỐC cho 1
                ô vài trăm px, với lưới tới 100 ảnh/dự án là tải hàng trăm MB không cần thiết. Đổi sang
                next/image (cần khai domain ở next.config.ts) -- Next.js tự resize + nén lại đúng kích
                thước hiển thị thật, giảm hẳn dung lượng tải. fill + object-contain giữ đúng layout cũ.
                loading="lazy" mặc định của next/image đã tự xử lý ảnh ngoài màn hình. */}
            <NextImage src={job.outputUrl} alt="" fill sizes="(max-width: 768px) 33vw, 20vw" className="object-contain" />
          </button>
        ) : job.status === "failed" ? (
          <div
            className="flex h-full w-full flex-col items-center justify-center gap-1 border border-red-900/60 bg-red-950/30 p-2 text-center"
            title={job.errorMessage ?? "Lỗi không rõ"}
          >
            <span className="text-lg">⚠️</span>
            <span className="line-clamp-3 text-[10px] text-red-300">{job.errorMessage ?? "Có lỗi xảy ra"}</span>
          </div>
        ) : job.status === "cancelled" ? (
          // SỬA (phản hồi thật user: "xóa khối này đi" chỉ vào khối storyError rời "Đã dừng theo yêu
          // cầu của bạn") — ô lưới giờ tự báo trạng thái hủy, không cần khối chữ rời nữa.
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-center text-zinc-500">
            <span className="text-lg">⊘</span>
            <span className="text-[10px]">Đã hủy</span>
          </div>
        ) : job.status === "scenes_ready" ? (
          // SỬA (phản hồi thật user: "cái này phải hiện thị trên ô phân cảnh đầu tiên và chưa có nút
          // hủy") — trước đây status "scenes_ready" (đã chia cảnh xong, CHƯA tạo ảnh thật, chờ khách
          // chủ động bấm) rơi vào nhánh spinner mặc định bên dưới, hiện sai chữ "Đang tạo..." dù chưa hề
          // có gì đang chạy -- đồng thời nút "Tạo ảnh"/"Hủy" thật lại nằm ở 1 khung tách riêng bên dưới
          // lưới. Giờ đưa thẳng 2 nút đó vào trong chính ô này.
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-2 text-center">
            <span className="text-[10px] text-zinc-400">Đã chia cảnh — chờ tạo ảnh</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  handleContinueToImages(job.id);
                }}
                disabled={storyContinuingImages}
                className="rounded-full border border-fuchsia-500 bg-fuchsia-500/20 px-2.5 py-1 text-[10px] font-medium text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {storyContinuingImages ? "Đang xử lý..." : "Tạo ảnh"}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  handleCancelStoryVideo(job.id);
                }}
                disabled={storyCancelling}
                className="rounded-full border border-zinc-500 px-2.5 py-1 text-[10px] font-medium text-zinc-300 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {storyCancelling ? "Đang hủy..." : "Hủy"}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-center text-zinc-400">
            <span className="animate-pulse text-lg">⏳</span>
            <span className="text-[10px]">Đang tạo...</span>
          </div>
        )}
        {job.status !== "pending" && job.status !== "processing" && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              if (confirm("Xoá mục này? Vĩnh viễn, không hoàn tác được.")) handleDeleteProjectJob(job.id, job.kind);
            }}
            className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1.5 text-white opacity-0 hover:bg-red-600 group-hover:opacity-100"
            aria-label="Xoá"
          >
            🗑️
          </button>
        )}
      </div>
    );
  }

  // SỬA (phản hồi thật user: lưới ảnh tab "hình ảnh" làm NỀN cuộn độc lập, 2 hàng x 4 cột, khối tab
  // toggle + viết prompt "đè" cố định phía trên — xem renderProjectGallery + khối sticky bên dưới) —
  // chỉ bật khi đang mở 1 dự án VÀ đang ở đúng tab "hình ảnh"; tab "video" hay chưa mở dự án nào vẫn
  // giữ nguyên lưới 8 cột/giới hạn chiều cao cũ, không đổi gì.
  const isImageGalleryOverlay = activeProjectId !== null && promptMediaTab === "hinh-anh";

  // SỬA (phản hồi thật user: thử masonry (CSS columns) rồi "đây là 1 hàng chứ đâu phải 2 hàng" — masonry
  // lấp cột theo thứ tự tài liệu chứ không theo hàng ngang, phá vỡ cảm giác "2 hàng N cột" đã quen —
  // user chốt quay lại lưới đều, ưu tiên hàng/cột đúng trước, xử lý tỉ lệ ảnh bằng AI để sau) — khôi
  // phục số cột co giãn theo storyAspectRatio (như trước khi thử masonry), kết hợp object-contain mới
  // (xem renderProjectJobTile) để ảnh sai tỉ lệ không bị cắt, chỉ letterbox nền tối thôi.
  const projectGridColsCount = storyAspectRatio === "16:9" ? 2 : storyAspectRatio === "9:16" ? 7 : 4;
  const projectTileRatioNumber = storyAspectRatio === "16:9" ? 16 / 9 : storyAspectRatio === "9:16" ? 9 / 16 : 1;

  // SỬA (phản hồi thật user: "có ảnh cũng vô nghĩa" — sau NHIỀU lần "đã kiểm chứng đúng bằng CSS" mà
  // production vẫn hiện sai (1 hàng thay vì 2), kể cả sau khi đổi hẳn sang style inline để loại trừ nghi
  // vấn Tailwind JIT — bằng chứng cho thấy vấn đề KHÔNG nằm ở việc chọn class/style nào, mà có thể là
  // khối cha (absolute inset-0) không cho ra chiều cao thật trên môi trường production vì lý do nào đó
  // chưa xác định được qua ảnh chụp từ xa) — bỏ hẳn việc PHÓ THÁC cho CSS flex/grid/absolute tính chiều
  // cao, ĐO TRỰC TIẾP bằng JS (ResizeObserver, luôn đúng 100% vì đọc thẳng kích thước đã render thật,
  // không qua suy luận CSS nào nữa) rồi gán cứng số pixel đo được vào style của khối lưới ảnh.
  const galleryWrapperRef = useRef<HTMLDivElement | null>(null);
  const galleryHeaderRef = useRef<HTMLDivElement | null>(null);
  const galleryGridRef = useRef<HTMLDivElement | null>(null);
  // SỬA (phản hồi thật user: đánh dấu 2 ảnh, lưới tràn xuống đè/khuất sau khối prompt nổi phía dưới) —
  // gốc lỗi: khối prompt (bọc trong promptBarWrapperRef) dùng position:absolute/bottom-0, RA KHỎI LUỒNG
  // document hẳn nên KHÔNG chiếm chỗ -- công thức cũ "available = wrapperEl.clientHeight -
  // headerEl.offsetHeight" tính hết chiều cao khung cha, không hề trừ đi phần bị khối prompt che ở dưới,
  // nên lưới "available" tính ra CAO HƠN khoảng trống thật sự còn nhìn thấy được, tràn xuống bị khối
  // prompt đè lên trên. Đo thêm chiều cao thật của khối prompt (promptBarWrapperRef) để trừ đúng.
  const promptBarWrapperRef = useRef<HTMLDivElement | null>(null);
  // SỬA (phản hồi thật user: "không cần co lại, bỏ giới hạn đó đi, cứ để kích thước đúng như bên chưa có
  // ảnh trong ô prompt" rồi sau đó bắt đúng bằng A/B test "4 cột lúc chưa gắn ảnh, 3 cột lúc đã gắn" ở
  // CÙNG 1 cỡ cửa sổ -- xác nhận bản sửa lần trước (cộng ngược offsetHeight hàng ảnh) vẫn SAI) — lý do
  // thật: khối prompt là `flex items-start` 2 CỘT (trái: chip+prompt, phải: toggle+nút Tạo) -- chiều cao
  // cả khối = max(cột trái, cột phải), KHÔNG PHẢI cộng dồn tuyến tính. Lúc CHƯA gắn ảnh, cột PHẢI
  // (toggle+nút Tạo) cao hơn cột trái -> cả khối cao theo cột phải (hằng số, không đổi). Lúc ĐÃ gắn ảnh,
  // cột trái cao thêm (hàng thumbnail) VƯỢT QUA cột phải -> cả khối đổi sang cao theo cột trái -- mức
  // tăng thật sự KHÔNG BẰNG đúng chiều cao hàng ảnh (vì trước đó cột phải vẫn "ăn bớt" 1 phần chênh lệch)
  // -- công thức "trừ rồi cộng ngược y hệt chiều cao hàng ảnh" bị THỪA, khiến "available" tính dư ra một
  // khoảng, hàng cao hơn thật, kéo theo ít cột hơn (3 thay vì 4) khi đã gắn ảnh. Đo riêng 2 cột (trái/
  // phải) để tính lại ĐÚNG theo max(), xem promptLeftColRef/promptRightColRef trong effect bên dưới.
  const promptImagesRowRef = useRef<HTMLDivElement | null>(null);
  const promptLeftColRef = useRef<HTMLDivElement | null>(null);
  const promptRightColRef = useRef<HTMLDivElement | null>(null);
  const [galleryGridHeightPx, setGalleryGridHeightPx] = useState<number | null>(null);
  // SỬA (phản hồi thật user: 1:1 "bỏ giới hạn đó đi mình cho 6 cột thôi... hàng dưới không bị giới hạn
  // bởi khung prompt") -- số cột vẫn phải TÍNH (không gán cứng 6), nhưng khi tính PHẢI bỏ luôn giới hạn
  // của khung prompt khỏi chiều cao dùng để tính (không chỉ bỏ ở bước lấp chiều rộng như lần sửa trước) --
  // đo thêm 1 chiều cao "không giới hạn" = khung cha trừ tiêu đề, KHÔNG trừ promptBarHeight nữa, riêng cho
  // 1:1 dùng chiều cao này để tính số cột/kích thước ô, nên hàng dưới mới thật sự không bị giới hạn bởi
  // khung prompt ngay từ bước tính số cột, không phải tràn ra sau khi đã tính xong như bản trước.
  const [galleryGridUnconstrainedHeightPx, setGalleryGridUnconstrainedHeightPx] = useState<number | null>(null);
  // SỬA (phản hồi thật user: "9:16 vẫn không kín khung, còn viền đen" — "em đo lại các chiều khung hình
  // xem" — đo lại mới phát hiện: công thức cũ tính chiều cao hàng = "chiều cao khung / 2", HOÀN TOÀN
  // không liên quan tới chiều RỘNG cột hay tỉ lệ ảnh đang chọn — chỉ tình cờ gần đúng ở vài trường hợp.
  // Ô muốn đúng tỉ lệ ảnh thật (vd 9:16) thì chiều cao PHẢI tính từ chiều rộng cột đã đo được: rowHeight
  // = colWidth / (ratioW/ratioH). Đo thêm chiều RỘNG khung lưới (galleryGridRef) để tính đúng công thức.
  const [galleryGridWidthPx, setGalleryGridWidthPx] = useState<number | null>(null);
  // SỬA (phản hồi thật user: "mỗi lần deploy xong lại bị tình trạng này" — viền đen quay lại sau mỗi lần
  // tải trang) — nguyên nhân thật: projectJobs tải về BẤT ĐỒNG BỘ (fetch sau khi trang đã render xong),
  // nên lúc effect này chạy LẦN ĐẦU, khối lưới ảnh (galleryGridRef) THƯỜNG CHƯA TỒN TẠI (projectJobs vẫn
  // rỗng = []), effect bỏ qua luôn observer.observe(gridEl) — và vì dependency chỉ có
  // isImageGalleryOverlay (không đổi khi ảnh tải xong), effect KHÔNG BAO GIỜ chạy lại để bắt kịp lúc
  // khối lưới ảnh thật sự mount — galleryGridWidthPx bị kẹt ở null vĩnh viễn, rơi về "1fr" (đoán theo
  // nội dung, bug cũ) mãi mãi cho tới khi khách đổi tab/dự án (kích hoạt lại effect qua
  // isImageGalleryOverlay đổi giá trị, chỉ là trùng hợp). Thêm projectJobs.length vào dependency để
  // effect CHẮC CHẮN chạy lại đúng lúc khối lưới ảnh vừa mount xong.
  useEffect(() => {
    if (!isImageGalleryOverlay) return;
    const wrapperEl = galleryWrapperRef.current;
    const headerEl = galleryHeaderRef.current;
    const gridEl = galleryGridRef.current;
    const promptBarEl = promptBarWrapperRef.current;
    const promptImagesRowEl = promptImagesRowRef.current;
    const promptLeftColEl = promptLeftColRef.current;
    const promptRightColEl = promptRightColRef.current;
    if (!wrapperEl || !headerEl) return;
    // SỬA (phản hồi thật user: "màn hình các ô bị nháy") — gốc lỗi: gridEl.clientWidth đo được BAO GỒM
    // cả việc thanh cuộn dọc có đang hiện hay không (overflow-y-auto) -- số cột/chiều rộng cột tính ra
    // từ đó LẠI ảnh hưởng ngược tới chiều cao nội dung (càng nhiều cột, cột càng hẹp, hàng càng thấp),
    // có thể đẩy nội dung tràn qua/dưới ngưỡng cần cuộn, khiến thanh cuộn tự ẩn/hiện liên tục -> vòng lặp
    // phản hồi (ẩn thanh cuộn -> rộng ra -> đổi cột -> tràn -> hiện thanh cuộn -> hẹp lại -> đổi cột ->
    // hết tràn -> ẩn thanh cuộn -> ...) -> nháy liên tục. Khoá luôn khoảng chừa chỗ cho thanh cuộn
    // (scrollbarGutter: stable, xem style bên dưới) để clientWidth không còn đổi theo việc có cuộn hay
    // không nữa, cắt đứt vòng lặp. Thêm làm tròn + bỏ qua setState khi giá trị không đổi (dù hiếm khi còn
    // cần sau khi khoá gutter) để chặn luôn phần dao động rất nhỏ (sub-pixel) còn sót lại.
    // Hàng thumbnail ảnh đã gắn (promptImagesRowEl) chỉ xuất hiện khi promptImages.length > 0 -- chiều
    // cao của nó CỘNG THÊM 1 khe hở "gap-3" (12px) mà chính nó tạo ra trong cột trái (so với lúc không có
    // hàng này) phải trừ ra khỏi chiều cao cột trái để tính ĐÚNG cột trái "như chưa gắn ảnh". Khối prompt
    // là flex items-start 2 cột (trái/phải), chiều cao cả khối = max(trái, phải), KHÔNG PHẢI cộng dồn --
    // "phần khung" (padding/viền của khối ngoài, không đổi dù có ảnh hay không) = chiều cao khối NGOÀI đo
    // được trừ đi max(2 cột) đo được NGAY LÚC ĐÓ (tự hiệu chỉnh, không gán cứng số padding). Từ đó suy
    // ra chiều cao khối prompt "như chưa gắn ảnh" = phần khung + max(cột trái đã trừ hàng ảnh, cột phải).
    const PROMPT_IMAGES_ROW_GAP_PX = 12;
    const recompute = () => {
      const promptBarHeight = promptBarEl?.offsetHeight ?? 0;
      const leftColHeight = promptLeftColEl?.offsetHeight ?? 0;
      const rightColHeight = promptRightColEl?.offsetHeight ?? 0;
      const innerRowHeight = Math.max(leftColHeight, rightColHeight);
      const chrome = promptBarEl ? promptBarHeight - innerRowHeight : 0;
      const promptImagesRowHeight = promptImagesRowEl ? promptImagesRowEl.offsetHeight + PROMPT_IMAGES_ROW_GAP_PX : 0;
      const leftColHeightWithoutImages = Math.max(0, leftColHeight - promptImagesRowHeight);
      const normalizedPromptBarHeight = promptBarEl
        ? chrome + Math.max(leftColHeightWithoutImages, rightColHeight)
        : promptBarHeight;
      const available = Math.round(wrapperEl.clientHeight - headerEl.offsetHeight - normalizedPromptBarHeight);
      if (available > 0) {
        setGalleryGridHeightPx((prev) => (prev === available ? prev : available));
      }
      // Chiều cao "không giới hạn bởi khung prompt" -- y hệt "available" nhưng KHÔNG trừ
      // normalizedPromptBarHeight, dành riêng cho chế độ tràn (xem isFillWidthOverflow bên dưới).
      const unconstrained = Math.round(wrapperEl.clientHeight - headerEl.offsetHeight);
      if (unconstrained > 0) {
        setGalleryGridUnconstrainedHeightPx((prev) => (prev === unconstrained ? prev : unconstrained));
      }
      if (gridEl && gridEl.clientWidth > 0) {
        const width = Math.round(gridEl.clientWidth);
        setGalleryGridWidthPx((prev) => (prev === width ? prev : width));
      }
    };
    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(wrapperEl);
    observer.observe(headerEl);
    if (gridEl) observer.observe(gridEl);
    if (promptBarEl) observer.observe(promptBarEl);
    if (promptImagesRowEl) observer.observe(promptImagesRowEl);
    if (promptLeftColEl) observer.observe(promptLeftColEl);
    if (promptRightColEl) observer.observe(promptRightColEl);
    return () => observer.disconnect();
    // optimisticPendingTile thêm vào deps: ô lạc quan khiến lưới mount SỚM HƠN projectJobs thật (xem
    // handlePromptCreate) -- effect phải chạy lại đúng lúc đó để gắn ResizeObserver, không đợi tới khi
    // projectJobs thật có dữ liệu. promptImages.length thêm vào deps: hàng thumbnail ảnh (promptImagesRowEl)
    // chỉ MOUNT/UNMOUNT theo đúng điều kiện này -- effect phải chạy lại đúng lúc đó để gắn/gỡ observer cho
    // nó, không đợi tới khi 1 dependency khác tình cờ đổi.
  }, [isImageGalleryOverlay, projectJobs.length, optimisticPendingTile, promptImages.length]);

  return (
    <div className="flex min-h-screen bg-black text-zinc-100">
      {/* Sidebar trái — xem video1.jpg. "Hình ảnh tham chiếu" trỏ sang trang quản lý kho tham chiếu đã
          có sẵn (/reference-elements); các mục còn lại chưa có trang đích riêng nên để dạng nút tĩnh
          (chrome bố cục, chưa phải navigation thật — đúng mô tả trong yêu cầu đợt này). */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-zinc-900 bg-zinc-800 p-5 lg:flex">
        {/* Logo "Video từ ý tưởng" — icon tròn thu nhỏ (không chữ, sidebar hẹp 240px), đặt trên cùng
            theo đúng vị trí thương hiệu chuẩn (góc trên-trái sidebar). */}
        <div className="mb-5 flex items-center gap-3">
          {/* viewBox cắt sát quanh khối tròn (trước đây dùng chung viewBox "0 0 680 320" của logo đầy đủ
              — khiến icon chỉ chiếm 1 góc nhỏ trong khung rộng, hiển thị bé tí dù width/height=32. Giờ
              cắt sát tâm (340,120) bán kính 92 nên icon lấp đầy khung, phóng to lên 48px mới thấy rõ. */}
          <svg width="48" height="48" viewBox="238 18 204 204" role="img" aria-label="Video từ ý tưởng">
            <defs>
              <linearGradient id="sidebarLogoGlow" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#22d3ee" />
                <stop offset="100%" stopColor="#d946ef" />
              </linearGradient>
              <radialGradient id="sidebarLogoBg" cx="35%" cy="30%" r="80%">
                <stop offset="0%" stopColor="#27272a" />
                <stop offset="100%" stopColor="#09090b" />
              </radialGradient>
            </defs>
            <circle cx="340" cy="120" r="92" fill="url(#sidebarLogoBg)" />
            <circle cx="340" cy="120" r="92" fill="none" stroke="url(#sidebarLogoGlow)" strokeWidth="6" opacity="0.9" />
            <path d="M312 78 L312 162 L376 120 Z" fill="url(#sidebarLogoGlow)" />
            <path d="M402 72 L408 86 L422 90 L408 94 L402 108 L396 94 L382 90 L396 86 Z" fill="#22d3ee" />
          </svg>
          <span className="text-base font-semibold leading-tight text-zinc-100">Không gian cho mọi ý tưởng</span>
        </div>
        <Link href="/" className="mb-6 text-sm font-medium text-zinc-400 hover:text-zinc-100">
          ← Danh mục
        </Link>
        <nav className="space-y-1 text-sm">
          {/* SỬA (phản hồi thật user: dự án mới tạo xuất hiện NGAY TRÊN "trang chủ") — danh sách dự án
              đã tạo, mỗi dòng bấm vào để lọc "Tạo" + lịch sử theo đúng dự án đó (activeProjectId). Bấm
              lại đúng dự án đang chọn thì bỏ chọn (quay về xem toàn bộ, không lọc). */}
          {(showAllProjectsList ? contentProjects : contentProjects.filter((p) => p.id === activeProjectId)).map((p) =>
            editingProjectId === p.id ? (
              <input
                key={p.id}
                type="text"
                value={editingProjectName}
                onChange={(e) => setEditingProjectName(e.target.value)}
                onBlur={() => handleRenameProject(p.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleRenameProject(p.id);
                  if (e.key === "Escape") setEditingProjectId(null);
                }}
                autoFocus
                className="block w-full rounded-lg border border-fuchsia-500/60 bg-zinc-700 px-3 py-2 text-fuchsia-400 focus:outline-none"
              />
            ) : (
              <div key={p.id} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    // Lưu nháp của dự án ĐANG mở (nếu có) trước khi rời đi — không chờ debounce 500ms,
                    // tránh mất vài trăm ms gõ cuối cùng nếu khách bấm chuyển dự án ngay sau khi gõ.
                    if (activeProjectId) saveDraftFor(activeProjectId);
                    setActiveProjectId((cur) => (cur === p.id ? null : p.id));
                  }}
                  className={`block w-full truncate rounded-lg px-3 py-2 pr-9 text-left ${
                    activeProjectId === p.id
                      ? "border border-fuchsia-500/60 bg-zinc-700 font-medium text-fuchsia-400"
                      : "text-zinc-300 hover:bg-zinc-900 hover:text-white"
                  }`}
                  title={p.name}
                >
                  {p.name}
                </button>
                {/* SỬA (phản hồi thật user: "tại tên của dự án có dấu 3 chấm khi bấm vào xổ ra các dòng
                    ứng dụng") — menu 3 chấm, chỉ 2 mục thật sự cần: Biên tập (đổi tên) + Xóa bỏ. */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenProjectMenuId((cur) => (cur === p.id ? null : p.id));
                  }}
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                  aria-label="Tuỳ chọn dự án"
                >
                  ⋮
                </button>
                {openProjectMenuId === p.id && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setOpenProjectMenuId(null)} />
                    <div className="absolute right-0 top-full z-20 mt-1 w-40 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800 py-1 text-sm shadow-xl">
                      <button
                        type="button"
                        onClick={() => startEditProject(p)}
                        className="block w-full px-3 py-2 text-left text-zinc-200 hover:bg-zinc-700"
                      >
                        ✏️ Biên tập
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteProject(p.id)}
                        className="block w-full px-3 py-2 text-left text-red-400 hover:bg-zinc-700"
                      >
                        🗑️ Xóa bỏ
                      </button>
                    </div>
                  </>
                )}
              </div>
            )
          )}
          <Link href="/" className="block rounded-lg px-3 py-2 text-zinc-300 hover:bg-zinc-900 hover:text-white">
            trang chủ
          </Link>
          {/* SỬA (phản hồi thật user: xoá link "3D Builder" ở sidebar — đã có nút "3D Builder" riêng
              ngay trong khối prompt (hình ảnh/video/3D Builder), để lại đây bị trùng thừa. */}
          <span className="block rounded-lg border border-fuchsia-500/60 bg-zinc-700 px-3 py-2 font-medium text-fuchsia-400">không gian cho mọi ý tưởng</span>
          <Link href="/reference-elements" className="block rounded-lg px-3 py-2 text-zinc-300 hover:bg-zinc-900 hover:text-white">
            hình ảnh tham chiếu
          </Link>
          <button type="button" className="block w-full rounded-lg px-3 py-2 text-left text-zinc-300 hover:bg-zinc-900 hover:text-white">
            Bộ sưu tập yêu thích
          </button>
          {/* SỬA (phản hồi thật user: "dự án của tôi" -> thay bằng "+ Dự án mới", bấm vào hiện modal đặt
              tên dự án) — nút tĩnh cũ không làm gì cả, giờ mở modal tạo dự án thật. */}
          <button
            type="button"
            onClick={() => setShowNewProjectModal(true)}
            className="block w-full rounded-lg px-3 py-2 text-left text-zinc-300 hover:bg-zinc-900 hover:text-white"
          >
            + Dự án mới
          </button>
          <button
            type="button"
            onClick={() => setShowAllProjectsList((v) => !v)}
            className={`block w-full rounded-lg px-3 py-2 text-left ${
              showAllProjectsList ? "border border-fuchsia-500/60 bg-zinc-700 font-medium text-fuchsia-400" : "text-zinc-300 hover:bg-zinc-900 hover:text-white"
            }`}
          >
            Tất cả các dự án
          </button>
        </nav>
        <div className="mt-auto flex items-center justify-between pt-4">
          <ThemeToggle />
          <div className="flex items-center gap-2">
            {/* Thêm nút đăng xuất — trước đây app không có cách nào đăng xuất từ giao diện (user phản
                hồi thật: không có nút đăng xuất), phải xoá cookie bằng tay/mở ẩn danh mới làm mới được
                phiên đăng nhập. signOut() đã có sẵn trong AuthProvider (lib/auth-context.tsx), chỉ
                thiếu chỗ gọi — xem app/wallet/page.tsx đã dùng y hệt. */}
            {user && (
              <button
                type="button"
                onClick={() => signOut()}
                className="rounded-full border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:border-zinc-500 hover:text-zinc-200"
              >
                Đăng xuất
              </button>
            )}
            <BalanceBadge />
          </div>
        </div>
      </aside>

      {/* Khối nội dung chính TÁCH RIÊNG khỏi sidebar — sidebar vuông góc, dính sát viền trang; khối
          này mới có bo góc + lề ngoài. SỬA (phản hồi thật user: đổi nền sang gradient đen->tím->trắng
          theo đúng ảnh mẫu) — màu đo thật từ ảnh mẫu (10 điểm dừng, lấy bằng sharp), dùng
          backgroundAttachment: "fixed" để gradient luôn giữ đúng hình dạng theo khung nhìn, không bị
          "dùng hết" rồi lặp lại/cắt cụt khi nội dung trang dài phải cuộn. */}
      <main
        className="m-3 flex min-w-0 flex-1 overflow-y-auto rounded-[32px]"
        style={{
          // SỬA (phản hồi thật user: "cho mờ đi thêm 1 tý") — ban đầu thử filter: saturate()/brightness()
          // trên chính <main>, nhưng filter áp dụng cho CẢ nội dung con bên trong (chữ/thẻ/ảnh), không chỉ
          // riêng nền — làm mờ luôn cả UI thật, sai ý. Đổi sang tính lại TRỰC TIẾP từng màu gradient (giảm
          // độ bão hoà ~35%, giảm độ sáng ~10%), chỉ ảnh hưởng đúng nền, không đụng nội dung.
          // SỬA tiếp (phản hồi thật user: "giảm độ trắng xuống 1 chút xíu") — giảm nhẹ độ sáng của 2 mốc
          // cuối cùng (92%, 100%), giữ nguyên mọi vị trí/màu khác.
          background:
            "linear-gradient(to bottom, #06040d 0%, #06060e 14%, #080812 26%, #0a0716 38%, #0f0823 48%, #15093b 56%, #1e0a5d 64%, #401c88 72%, #60498a 82%, #7257a3 92%, #8b8891 100%)",
          backgroundAttachment: "fixed",
        }}
      >
        {/* SỬA (phản hồi thật user: "đẩy 2 khối hình ảnh/video và khối viết prompt xuống sát mép dưới")
            — min-h-full + flex-col để khối "mt-auto" bên dưới (bọc quanh 2 khối chip+prompt) có chỗ đẩy
            xuống đáy khung thay vì đứng ngay dưới tiêu đề như trước. */}
        {/* SỬA (phản hồi thật user: "cho sát xuống viền xám hình nền") — bớt hẳn đệm dưới (pb-8 -> pb-2)
            cho cả 2 trường hợp, để khối đã đẩy bằng mt-auto nằm sát luôn viền dưới cùng của khung chính,
            không còn khoảng đệm thừa giữa khối và mép khung. */}
        {/* SỬA (phản hồi thật user: "cho ảnh ra hai bên còn trống thấy không" — lưới ảnh bị bó hẹp giữa
            trang, 2 bên thừa rất nhiều khoảng trống tối) — khi isImageGalleryOverlay, bỏ hẳn max-w-5xl ở
            khối NGOÀI này để lưới ảnh dùng hết chiều ngang thật của khung chính; tiêu đề + khối prompt
            vẫn được bọc riêng trong 1 khối max-w-5xl con bên dưới (y hệt độ rộng cũ) để không đổi gì về
            layout của chúng. Mọi trường hợp khác (tab video, chưa mở dự án) giữ nguyên max-w-5xl như cũ. */}
        <div className={`relative flex min-h-full w-full flex-col px-6 ${isImageGalleryOverlay ? "pt-4" : activeProjectId ? "pb-2 pt-4" : "pb-2 pt-8"} ${isImageGalleryOverlay ? "" : "mx-auto max-w-5xl"}`}>
          {/* SỬA (phản hồi thật user: "mọi thao tác phải lưu trong dự án không cần khởi tạo thành công
              mới lưu" — đổi nguồn từ generation_history (chỉ có job thành công) sang projectJobs (đọc
              thẳng prompt_image_jobs, đủ trạng thái kể cả lỗi) để lưới dự án hiện ĐÚNG mọi lượt đã thử).
              Bấm lại đúng tên dự án trong sidebar để bỏ chọn, quay về giao diện mặc định. */}
          {/* SỬA (phản hồi thật user: "cho ảnh xát lên nền trên đồng thời kéo phần tạo prompt lên không
              bị mép dưới che mất") — giảm hẳn khoảng trống phía trên (pt-4 thay py-8) và dưới khối
              gallery (mb-4 thay mb-10) khi đang mở 1 dự án, để lưới ảnh + ô viết prompt + nút "Tạo" gọn
              lại vừa màn hình hơn, đỡ phải cuộn mới thấy nút "Tạo". */}
          {activeProjectId && isImageGalleryOverlay ? (
            // SỬA (phản hồi thật user: "gửi số 8px rồi mà mãi không khớp" — mọi lần đoán bằng vh đều
            // sai vì không biết chính xác <main> còn lại bao nhiêu chỗ trống thật) — bỏ hẳn việc đoán
            // vh, dùng absolute inset-0 để khối này LUÔN khớp đúng 100% không gian còn lại của khối cha
            // (đã có position:relative), không cần tính toán gì nữa. flex-col bên trong: header tự
            // nhiên, khối lưới ảnh flex-1 chiếm hết phần còn lại, pb-2 (8px) là khoảng cách chính xác
            // tới mép dưới mà anh yêu cầu.
            <div ref={galleryWrapperRef} className="absolute inset-0 flex flex-col px-6 pb-2 pt-4">
              <div ref={galleryHeaderRef} className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-semibold text-white">
                  {contentProjects.find((p) => p.id === activeProjectId)?.name ?? "Dự án"}
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveProjectId(null)}
                  className="text-sm text-zinc-400 hover:text-white"
                >
                  Thoát dự án
                </button>
              </div>
              {(() => {
                // SỬA (phản hồi thật user: "bấm Tạo phải lập tức chia lưới + hiện 'đang tạo' ngay trong
                // ô đầu tiên") -- ghép ô lạc quan vào ĐẦU mảng job thật khi đang chờ server trả lời, để
                // lưới hiện ra NGAY lúc bấm "Tạo" (không đợi projectJobs thật tải xong), ô đầu tiên tự
                // mang trạng thái "Đang tạo..." qua đúng nhánh status mặc định của renderProjectJobTile
                // (status khác "done"/"failed" -> hiện spinner).
                const optimisticTile: ProjectJobItem = {
                  id: -1,
                  kind: "prompt_image",
                  prompt: "",
                  status: "processing",
                  outputUrl: null,
                  errorMessage: null,
                  createdAt: new Date().toISOString(),
                };
                const displayJobs = optimisticPendingTile ? [optimisticTile, ...projectJobs] : projectJobs;
                // SỬA (phản hồi thật user: "không, anh muốn khi nhấn chọn vào nút tỷ lệ trong dự án là
                // hiện luôn" — trước đây dự án RỖNG chỉ hiện 1 dòng chữ, không có lưới nào cả, nên đổi
                // tỷ lệ ảnh không thấy gì thay đổi, phải đợi tạo xong ảnh thật mới thấy lưới) — bỏ hẳn
                // nhánh "return sớm" khi rỗng, LUÔN render lưới thật (toàn ô trống dashed nếu chưa có
                // job nào) để đổi tỷ lệ ảnh (storyAspectRatio) là thấy ngay số cột/hàng cập nhật tức
                // thì, không cần tạo ảnh thật trước.
                // SỬA (phản hồi thật user: "không, em phải tính đúng, còn thừa bao nhiêu thì để trống
                // sang bên phải") -- trước đây LÀM TRÒN số cột rồi ép minmax(0,1fr) giãn đều lấp hết
                // chiều rộng -> ô bị kéo giãn/co lại khỏi đúng tỉ lệ để vừa khít, không còn chính xác.
                // Giờ đổi lại đúng yêu cầu: KHÔNG làm tròn, KHÔNG giãn ô -- lấy số cột NGUYÊN LỚN NHẤT
                // (Math.floor) sao cho mỗi cột ĐÚNG CHÍNH XÁC chiều rộng lý tưởng (rowHeight × tỉ lệ ảnh,
                // gán cứng px chứ không phải 1fr), phần dư còn lại (chưa đủ 1 cột trọn vẹn) để TRỐNG bên
                // phải, không kéo giãn ô cuối cùng để lấp đầy.
                // SỬA (phản hồi thật user: "thanh trượt để làm gì" chỉ vào thanh cuộn ngang mới xuất
                // hiện) -- công thức Math.floor ở trên CHƯA trừ khe hở (gap-1 = 4px) GIỮA các cột, nên
                // N cột thật ra chiếm N×idealColWidthPx + (N-1)×4px, vượt quá chiều rộng khung đo được 1
                // chút -> trình duyệt tự bật overflow-x:auto (theo spec CSS, overflow-y khác "visible" thì
                // overflow-x mặc định cũng tự thành "auto"), ra thanh cuộn ngang dù chỉ lệch vài px. Đưa
                // khe hở vào đúng phương trình (N×w + (N-1)×gap ≤ khung) rồi khoá hẳn overflow-x: hidden
                // để chắc chắn không bao giờ cuộn ngang, kể cả khi còn sai số làm tròn rất nhỏ.
                // SỬA (phản hồi thật user: "16:9 cho cố định 4 cột..." rồi sau đó "không, lúc mình code ở
                // HD và đối chiếu sang 2K thì sai rồi") -- số "4 cột" từng gán cứng cho riêng 16:9 chỉ là
                // ĐOÁN mắt thường khớp ở 1 độ phân giải cụ thể lúc test (HD), không phải công thức tính --
                // sai lệch ngay khi đổi sang màn hình khác (2K, 4K...) vì không co giãn theo chiều rộng
                // khung thật. Bỏ hẳn nhánh gán cứng "4", quay lại DÙNG CHUNG đúng 1 công thức tính cho MỌI
                // tỉ lệ (kể cả 16:9): số cột = Math.floor(chiều rộng khung thật / (rowHeight cố định theo
                // "luôn đúng 2 hàng" × tỉ lệ ảnh)) -- công thức này tự scale đúng theo bất kỳ độ phân giải
                // màn hình nào vì mọi số liệu đều đo trực tiếp bằng ResizeObserver lúc chạy, không có số
                // nào gán cứng tay nữa.
                const GRID_GAP_PX = 4;
                // SỬA (phản hồi thật user: "em làm riêng từng tỷ lệ 1 thôi" -- đứng sau sự cố sửa 9:16
                // lại vô tình đụng luôn 1:1 do dùng chung 1 điều kiện) -- từ đây viết tách HẲN 3 nhánh độc
                // lập theo đúng storyAspectRatio, không còn biến gộp chung (isFillWidthOverflow) nào nữa.
                // Mỗi nhánh tự đứng riêng, sửa nhánh nào chỉ nhánh đó đổi, không lo ảnh hưởng chéo nữa.
                const unconstrainedRowHeightPx =
                  galleryGridUnconstrainedHeightPx != null ? (galleryGridUnconstrainedHeightPx - GRID_GAP_PX) / 2 : null;

                let computedColsCount: number;
                let idealColWidthPx: number | null;
                let rowHeightPx: number | null;

                if (storyAspectRatio === "9:16") {
                  // SỬA (phản hồi thật user: "tỷ lệ 9:16 là 2 hàng 6 cột" rồi "cho 7 cột 2 hàng") -- đồng
                  // bộ đúng công thức đã chốt cho 1:1 và 16:9: số cột CỐ ĐỊNH = 7, rìa 10px mỗi bên, chiều
                  // rộng tính TRƯỚC, chiều cao suy ra từ chiều rộng ÷ tỉ lệ ảnh -- không giới hạn bởi khung
                  // prompt, tràn thì cuộn, dư thì để nguyên, y hệt 2 tỉ lệ kia.
                  const FIXED_MARGIN_PER_SIDE_PX = 10;
                  const FIXED_COLS_COUNT_9BY16 = 7;
                  const innerWidthPx = galleryGridWidthPx != null ? galleryGridWidthPx - 2 * FIXED_MARGIN_PER_SIDE_PX : null;
                  const tileWidthPx =
                    innerWidthPx != null
                      ? (innerWidthPx - (FIXED_COLS_COUNT_9BY16 - 1) * GRID_GAP_PX) / FIXED_COLS_COUNT_9BY16
                      : null;
                  computedColsCount = FIXED_COLS_COUNT_9BY16;
                  idealColWidthPx = tileWidthPx;
                  rowHeightPx = tileWidthPx != null ? tileWidthPx / projectTileRatioNumber : null;
                } else if (storyAspectRatio === "1:1") {
                  // SỬA (phản hồi thật user: "yêu cầu là 5 ô vậy mà em làm 7 ô" -- số liệu thật đo qua
                  // DevTools (getBoundingClientRect) xác nhận: ĐÚNG 5 cột + vuông theo quy tắc rìa 10px
                  // VỐN ĐÃ tự tràn ~87px qua khung prompt rồi -- không cần công thức riêng biệt/multiplier
                  // nào cả. Lần đầu tiên thử bản này, em kết luận "không tràn" là do đọc nhầm ảnh chụp,
                  // không phải do công thức sai. Quay lại bản đơn giản nhất: 5 cột cố định, vuông, chiều
                  // rộng = (chiều rộng khung thật − 20px rìa) ÷ 5.
                  const FIXED_MARGIN_PER_SIDE_PX = 10;
                  const FIXED_COLS_COUNT_1BY1 = 5;
                  const innerWidthPx = galleryGridWidthPx != null ? galleryGridWidthPx - 2 * FIXED_MARGIN_PER_SIDE_PX : null;
                  const squareTileSizePx =
                    innerWidthPx != null
                      ? (innerWidthPx - (FIXED_COLS_COUNT_1BY1 - 1) * GRID_GAP_PX) / FIXED_COLS_COUNT_1BY1
                      : null;
                  computedColsCount = FIXED_COLS_COUNT_1BY1;
                  idealColWidthPx = squareTileSizePx;
                  rowHeightPx = squareTileSizePx;
                } else {
                  // 16:9 -- SỬA (phản hồi thật user: "em áp dụng nó sang tỷ lệ 16:9 là 2 hàng 4 cột") --
                  // áp dụng đúng công thức đã chốt cho 1:1: số cột CỐ ĐỊNH = 4, rìa 10px mỗi bên, không
                  // giới hạn bởi khung prompt (rowHeight tính từ colWidth ÷ tỉ lệ ảnh, không ép vừa khung
                  // chứa) -- tràn thì cuộn, dư thì để nguyên, y hệt 1:1.
                  const FIXED_MARGIN_PER_SIDE_PX = 10;
                  const FIXED_COLS_COUNT_16BY9 = 4;
                  const innerWidthPx = galleryGridWidthPx != null ? galleryGridWidthPx - 2 * FIXED_MARGIN_PER_SIDE_PX : null;
                  const tileWidthPx =
                    innerWidthPx != null
                      ? (innerWidthPx - (FIXED_COLS_COUNT_16BY9 - 1) * GRID_GAP_PX) / FIXED_COLS_COUNT_16BY9
                      : null;
                  computedColsCount = FIXED_COLS_COUNT_16BY9;
                  idealColWidthPx = tileWidthPx;
                  rowHeightPx = tileWidthPx != null ? tileWidthPx / projectTileRatioNumber : null;
                }
                return (
                  <>
                    {displayJobs.length === 0 && (
                      <p className="mb-2 text-center text-sm text-zinc-400">
                        Dự án này chưa có nội dung nào — tạo ảnh bên dưới sẽ tự gom vào đây.
                      </p>
                    )}
                    <div
                      ref={galleryGridRef}
                      className="no-scrollbar -mx-6 grid min-h-0 gap-1 overflow-y-auto overflow-x-hidden px-2"
                      style={{
                        height: galleryGridHeightPx != null ? `${galleryGridHeightPx}px` : undefined,
                        flex: galleryGridHeightPx != null ? "none" : "1 1 0%",
                        gridTemplateColumns:
                          idealColWidthPx != null
                            ? `repeat(${computedColsCount}, ${idealColWidthPx.toFixed(2)}px)`
                            : `repeat(${computedColsCount}, minmax(0, 1fr))`,
                        // SỬA (phản hồi thật user, riêng tỉ lệ 1:1: "chia lại 5 cột và tính làm sao cho
                        // chừa rìa bên trái và rìa bên phải bằng nhau") -- trước đây MỌI tỉ lệ đều
                        // justifyContent: "start" (lưới dính sát trái, khoảng dư dồn hết bên phải). Riêng
                        // 1:1 đổi sang "center" để khoảng dư chia đều 2 bên, rìa trái/phải bằng nhau. 9:16
                        // và 16:9 CHƯA đụng tới (giữ "start" như cũ) vì đang làm riêng từng tỉ lệ 1, chưa
                        // tới lượt chúng.
                        justifyContent: storyAspectRatio === "1:1" ? "center" : "start",
                        // SỬA (phản hồi thật user: "em đã không kéo hàng 2 xuống mà em lại làm cho hàng 2
                        // chiều cao bị ngắn lại rồi") -- thử "Xpx 1fr" cho hàng 2 tự giãn đã SAI: khi hàng
                        // 1 (cỡ cố định) đã to hơn cả khung chứa (màn hình rộng), phần "1fr" không còn
                        // chỗ trống nào để giãn, bị co gần về 0 thay vì tràn ra ngoài như hàng 1 -- hiểu
                        // sai cách CSS 1fr hoạt động. Trả lại gridAutoRows đều cho mọi hàng (bản đã xác
                        // nhận hoạt động đúng: 2 hàng bằng nhau, tự tràn + cuộn được khi màn hình đủ rộng).
                        gridAutoRows: rowHeightPx != null ? `${rowHeightPx.toFixed(2)}px` : "1fr",
                      }}
                    >
                      {displayJobs.map((job) => renderProjectJobTile(job, true))}
                      {Array.from({
                        length:
                          Math.max(computedColsCount * 2, Math.ceil(displayJobs.length / computedColsCount) * computedColsCount) -
                          displayJobs.length,
                      }).map((_, i) => renderEmptyProjectTile(`empty-${i}`, true))}
                    </div>
                  </>
                );
              })()}
            </div>
          ) : activeProjectId ? (
            <div className="mb-4">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-semibold text-white">
                  {contentProjects.find((p) => p.id === activeProjectId)?.name ?? "Dự án"}
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveProjectId(null)}
                  className="text-sm text-zinc-400 hover:text-white"
                >
                  Thoát dự án
                </button>
              </div>
              {/* SỬA (phản hồi thật user: "để thử em cứ cho khi khách chọn vào nút tỷ lệ ảnh" — test
                  trước, chỉnh chính xác sau) — số cột giờ co giãn theo storyAspectRatio
                  (projectGridColsCount) giống lưới tab "hình ảnh", thay vì cố định 8 cột như trước. */}
              {projectJobs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-zinc-600 p-8 text-center text-sm text-zinc-400">
                  Dự án này chưa có nội dung nào — tạo ảnh bên dưới sẽ tự gom vào đây.
                </div>
              ) : (
                <div
                  className="grid auto-rows-fr gap-3 overflow-y-auto pr-1"
                  style={{
                    gridTemplateColumns: `repeat(${projectGridColsCount}, minmax(0, 1fr))`,
                    maxHeight: `calc(2 * (((100% - ${projectGridColsCount - 1} * 0.75rem) / ${projectGridColsCount})) + 0.75rem)`,
                  }}
                >
                  {projectJobs.map((job) => renderProjectJobTile(job))}
                  {Array.from({
                    length:
                      Math.max(projectGridColsCount * 2, Math.ceil(projectJobs.length / projectGridColsCount) * projectGridColsCount) -
                      projectJobs.length,
                  }).map((_, i) => renderEmptyProjectTile(`empty-${i}`))}
                </div>
              )}
            </div>
          ) : (
            <div className="mb-10 grid grid-cols-1 gap-4 sm:grid-cols-3">
              {/* Carousel/slider — placeholder tĩnh, chưa cần logic carousel thật ở đợt này. */}
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="flex h-28 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-500 to-blue-400 text-sm font-medium text-white shadow-lg"
                >
                  carousel/slider
                </div>
              ))}
            </div>
          )}

          {/* Tiêu đề + khối prompt (+ khu vực tiến trình/kết quả bên dưới) LUÔN bó hẹp max-w-5xl như cũ,
              kể cả khi khối NGOÀI đã bỏ max-w-5xl cho lưới ảnh overlay — tự bọc riêng 1 lớp max-w-5xl ở
              đây, không phụ thuộc khối cha nữa. */}
          {/* SỬA (phản hồi thật user: "khối hình ảnh/video + viết prompt không nằm trong luồng bình
              thường — nổi/đè cố định 1 vị trí trên ảnh, ảnh vẫn nằm nguyên phía sau") — khi
              isImageGalleryOverlay, khối NGOÀI này (bọc tiêu đề + khối prompt) đổi hẳn sang
              position:absolute, ghim cố định vào đáy khung cha (position:relative ở trên) bằng
              inset-x-0 bottom-0 + mx-auto/max-w-5xl vẫn giữ nguyên để tự căn giữa bên trong track full
              width đó (margin:auto vẫn hoạt động bình thường với absolute khi left/right cùng đặt 0).
              Vì là absolute, khối này RA KHỎI LUỒNG hẳn — không chiếm chỗ, không đẩy lưới ảnh lên/xuống
              — lưới ảnh phía sau cứ trải dài hết khung, chỉ bị khối này che 1 phần cố định. */}
          <div
            ref={promptBarWrapperRef}
            className={
              // SỬA (phản hồi thật user: "cắt bỏ phần vuông màu xám bên ngoài đường viền đi, chỉ giữ lại
              // từ viền màu xám trở vào trong" — khối NGOÀI này trước có riêng bg-zinc-700 + px-6 pb-2
              // pt-3 của nó, tạo ra 1 hình chữ nhật xám LỚN HƠN bao ngoài khối có viền bo tròn bên trong
              // — bỏ hẳn nền + đệm của khối NGOÀI (chỉ còn lo định vị/căn giữa), dời nền xám + đệm vào
              // đúng khối CÓ VIỀN bên trong, để viền xám chính là mép ngoài cùng nhìn thấy được.
              // SỬA (phản hồi thật user: "tại đây cũng cho xuống" — khoanh đỏ đúng lúc CHƯA mở dự án
              // (trang mặc định) — mt-auto vẫn chưa đủ sát mép dưới bằng absolute) — bỏ hẳn điều kiện
              // activeProjectId, luôn dùng absolute/bottom-0 ở MỌI trạng thái (có dự án hay không, tab
              // nào cũng vậy) để luôn ghim chắc chắn sát đáy khung.
              "absolute inset-x-0 bottom-0 z-10 mx-auto w-full max-w-5xl"
            }
          >
          {/* SỬA (phản hồi thật user: "không chỉ ở tab hình ảnh khi đã tạo ảnh thôi" — thu hẹp lại, lúc
              đầu em ẩn theo CẢ tab "hình ảnh" kể cả khi chưa mở dự án, sai) — chỉ ẩn tiêu đề khi đúng
              isImageGalleryOverlay (tab "hình ảnh" + đang mở 1 dự án đã có nội dung), còn tab "hình ảnh"
              lúc CHƯA mở dự án (trang mặc định) vẫn hiện tiêu đề như cũ. */}
          {!isImageGalleryOverlay && (
            <h1 className={`text-center font-bold text-white ${activeProjectId ? "mb-3 text-xl sm:text-2xl" : "mb-6 text-3xl sm:text-4xl"}`}>
              Không gian cho mọi ý tưởng
            </h1>
          )}

          {/* Khối prompt chính — tab "video" dùng layout GỘP 1 khối duy nhất (tab toggle + hàng icon +
              ô prompt + hàng chip preset + nút "tạo" đều nằm trong 1 rounded-2xl box), đúng cấu trúc
              ảnh mẫu Higgsfield anh gửi (annotation mũi tên đỏ) thay vì tách cột tab riêng + box riêng
              + nút "tạo" đứng ngoài như trước. Thứ tự 2 hàng đã đảo theo mũi tên: hàng "+/@/🎥/model/
              1080/tỉ lệ/thời gian/âm thanh" nằm TRÊN (cùng dòng với tab toggle), hàng chip preset "tài
              liệu tham khảo/máy ảnh/bảng màu/ánh sáng/thiết lập phim tự động" nằm NGAY DƯỚI ô prompt.
              Tab "hình ảnh" CHƯA đổi — anh nói sẽ gửi ảnh mẫu riêng cho tab đó sau, nên giữ nguyên
              layout cũ (cột tab riêng bên trái + box riêng + nút "tạo" đứng ngoài) ở nhánh else. */}
          {/* Khối cha (ở trên) giờ LUÔN absolute/ghim sát đáy ở mọi trạng thái, nên "mt-auto" không còn
              cần thiết ở đây nữa. */}
          <div>
          {promptMediaTab === "video" ? (
            // SỬA (phản hồi thật user: "sang tab video em cũng làm như vậy cho anh" — áp dụng ĐÚNG bố cục
            // 2 cột + nền đen + bo góc nhẹ vừa làm cho tab "hình ảnh" sang tab "video"): outer rounded-2xl
            // bg-black (thay rounded-[44px] bg-zinc-700), 2 cột flex-row (trái: toolbar+prompt gộp 1 khối
            // không viền tím; phải: toggle hình-ảnh/video xếp dọc nền đen + nút Tạo/Hủy).
            <div className="flex flex-col gap-2 rounded-2xl border border-zinc-500 bg-black p-3">
              <div className="flex items-start gap-3">
                {/* CỘT TRÁI — chip preset (tài liệu tham khảo/máy ảnh/bảng màu/ánh sáng/thiết lập phim tự
                    động) + ô prompt + hàng icon dưới (upload/mention/camera/model/độ phân giải/tỉ lệ/thời
                    gian), gộp chung 1 khối liền mạch, không viền/glow tím riêng. */}
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setPickerModal({ defaultTab: "reference", forMention: false })}
                  className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                >
                  tài liệu tham khảo
                </button>

                <button
                  type="button"
                  onClick={() => setCameraModalOpen(true)}
                  className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="#22d3ee" strokeWidth="1.5" className="h-5 w-5 shrink-0">
                    <rect x="3" y="7" width="18" height="13" rx="2" />
                    <path d="M8 7l2-3h4l2 3" />
                    <circle cx="12" cy="13.5" r="3.2" />
                  </svg>
                  máy ảnh
                </button>

                <button
                  type="button"
                  onClick={() => setColorModalOpen(true)}
                  className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                >
                  <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0">
                    <circle cx="12" cy="12" r="9" fill="none" stroke="#22d3ee" strokeWidth="1.5" />
                    <path d="M12 3a9 9 0 0 1 9 9h-9z" fill="#22d3ee" />
                  </svg>
                  bảng màu
                </button>

                <button
                  type="button"
                  onClick={() => setLightModalOpen(true)}
                  className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="#22d3ee" strokeWidth="1.5" className="h-5 w-5 shrink-0">
                    <circle cx="12" cy="12" r="5" />
                    <path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4" />
                  </svg>
                  ánh sáng
                </button>

                <button
                  type="button"
                  title="Sắp ra mắt"
                  className="rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                >
                  thiết lập phim tự động
                </button>
                </div>

                {/* SỬA (phản hồi thật user: "tạo 1 đường viền mờ dưới các thanh công cụ để ngăn cách với
                    viết prompt, ở cả 2 tab") — đường kẻ mờ phân cách hàng chip công cụ khỏi phần ô prompt
                    bên dưới. */}
                <div className="h-px bg-zinc-800" />

                {promptImages.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {/* SỬA (phản hồi thật user: "tên ... không xuất hiện ... chỉ cần trỏ chuột và nhấp
                        vào là tên hiện ra ngay chỗ đang viết prompt") — nhãn @element_id hiện dưới mỗi
                        ảnh đã gắn (nếu đến từ kho tham chiếu, có elementId); bấm vào nhãn mới chèn
                        @mention vào đúng vị trí con trỏ trong ô prompt — gắn ảnh KHÔNG còn tự động chèn
                        mention nữa (xem ReferencePickerModal.handlePickElement), đây là bước chủ động
                        riêng. */}
                    {promptImages.map((url, i) => (
                      <div key={i} className="flex w-14 flex-col items-center gap-1">
                        <div
                          role="button"
                          onClick={() => setZoomedPromptImage(url)}
                          className="group relative h-14 w-14 cursor-pointer overflow-hidden rounded-lg border border-zinc-700"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={url} alt="" className="h-full w-full object-cover" />
                          <span
                            role="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removePromptImage(url, i);
                            }}
                            title="Xoá"
                            className="absolute right-1 top-1 hidden rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] text-white hover:bg-red-600 group-hover:flex"
                          >
                            ✕
                          </span>
                        </div>
                        {promptImageMeta[url]?.elementId && (
                          <button
                            type="button"
                            onClick={() => insertMentionAtCursor(promptImageMeta[url].elementId)}
                            className="w-full truncate text-center text-[10px] text-zinc-400 hover:text-fuchsia-400"
                            title={`Bấm để chèn @${promptImageMeta[url].elementId} vào prompt — ${promptImageMeta[url].name}`}
                          >
                            @{promptImageMeta[url].elementId}
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => setPickerModal({ defaultTab: "upload", forMention: false })}
                      title="Thêm ảnh"
                      className="flex h-14 w-14 items-center justify-center rounded-lg border border-dashed border-zinc-600 text-lg text-zinc-400 hover:border-zinc-400 hover:text-zinc-200"
                    >
                      +
                    </button>
                  </div>
                )}
                {/* SỬA (phản hồi thật user: "thu ngắn chiều cao khi đã chọn ảnh xuống trong tab video") —
                    4 dòng khi chưa có ảnh nào gắn, chỉ 2 dòng khi đã có ít nhất 1 ảnh (ảnh preview đã
                    chiếm chỗ phía trên rồi, không cần ô prompt cao như lúc trống). */}
                <textarea
                  ref={promptTextareaRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="viết prompt"
                  rows={promptImages.length > 0 ? 2 : 4}
                  className="w-full resize-none bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                />

                {/* Hàng dưới ô prompt — icon toolbar (+/@/🎥/model/1080p/tỉ lệ), ĐÚNG vị trí ảnh mẫu.
                    Giữ thêm "thời gian" khi model cần chọn độ dài clip (chức năng thật, ảnh mẫu không
                    có vì model mặc định không cần) — "âm thanh" đã xoá hẳn vì vốn chỉ trang trí, không
                    có chức năng gì. */}
                <div className="flex flex-wrap items-center gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setPickerModal({ defaultTab: "upload", forMention: false })}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-700 text-base text-zinc-200 hover:bg-zinc-600"
                  title="Tải ảnh lên"
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={() => setPickerModal({ defaultTab: "reference", forMention: true })}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-700 text-base text-zinc-200 hover:bg-zinc-600"
                  title="Chèn @mention từ kho tham chiếu"
                >
                  @
                </button>
                <button
                  type="button"
                  title="Thiết lập máy quay/ánh sáng — sắp ra mắt cho prompt bar"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-700 text-base text-zinc-200 hover:bg-zinc-600"
                >
                  🎥
                </button>

                {/* Khung viền bao quanh cụm model/độ phân giải/tỉ lệ — đúng ảnh mẫu (3 chip này đi
                    chung 1 khối có viền, tách biệt trực quan khỏi +/@/🎥 đứng riêng bên trái). */}
                <div className="flex items-center gap-2 rounded-full border border-zinc-600 p-1">
                {storyVideoModels.length > 0 && (
                  <select
                    value={storyVideoModelKey ?? ""}
                    onChange={(e) => setStoryVideoModelKey(e.target.value || null)}
                    className="h-9 rounded-full bg-zinc-700 px-3 text-xs text-zinc-200 outline-none"
                  >
                    <option value="">model</option>
                    {storyVideoModels.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
                {storyVideoModels.length === 0 && (
                  <span className="flex h-9 items-center rounded-full bg-zinc-700 px-3 text-xs text-zinc-400">model</span>
                )}

                <span className="flex h-9 items-center rounded-full bg-zinc-700 px-3 text-xs text-zinc-400">{storyResolutionKey ?? "1080"}p</span>

                <select
                  value={storyAspectRatio}
                  onChange={(e) => setStoryAspectRatio(e.target.value)}
                  className="h-9 rounded-full bg-zinc-700 px-3 text-xs text-zinc-200 outline-none"
                >
                  {["16:9", "9:16", "1:1"].map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
                </div>

                {/* "thời gian" (chọn độ dài clip) CHỈ hiện khi model đang chọn thật sự có giá theo thời
                    lượng — ảnh mẫu không có chip này (model mặc định không cần chọn), và "âm thanh" đã
                    bỏ hẳn vì vốn chỉ là placeholder trang trí, không có chức năng gì (không onClick/
                    không select) — xoá đi khớp ảnh mẫu mà không mất tính năng thật nào. */}
                {storyVideoModels.find((m) => m.key === storyVideoModelKey)?.duration_price_vnd && (
                  <select
                    value={storyDurationKey ?? ""}
                    onChange={(e) => setStoryDurationKey(e.target.value || null)}
                    className="h-9 rounded-full bg-zinc-700 px-3 text-xs text-zinc-200 outline-none"
                  >
                    <option value="">thời gian</option>
                    {Object.keys(storyVideoModels.find((m) => m.key === storyVideoModelKey)?.duration_price_vnd ?? {}).map((key) => (
                      <option key={key} value={key}>
                        {key}
                      </option>
                    ))}
                  </select>
                )}
                </div>
                </div>

                {/* CỘT PHẢI — toggle hình-ảnh/video xếp dọc (nền đen) + nút Tạo/Hủy, giống hệt bố cục
                    tab "hình ảnh". */}
                <div className="flex w-36 shrink-0 flex-col gap-3">
                  <div
                    className="flex flex-col overflow-hidden rounded-2xl border border-fuchsia-500/60 bg-black"
                    style={{ boxShadow: "0 0 10px -2px rgba(217,70,239,0.6)" }}
                  >
                    <button
                      type="button"
                      onClick={() => setPromptMediaTab("hinh-anh")}
                      className="px-4 py-2.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      hình ảnh
                    </button>
                    <div className="h-px bg-zinc-700" />
                    <button type="button" className="bg-zinc-200 px-4 py-2.5 text-sm font-medium text-zinc-900">
                      video
                    </button>
                    <div className="h-px bg-zinc-700" />
                    {/* SỬA (phản hồi thật user: "làm thêm 1 nút nữa... 3 là 3D Builder" — thêm nút thứ 3
                        xếp chung cột dọc với hình-ảnh/video, điều hướng thẳng sang trang /3d-builder có
                        sẵn (cùng đích đến với link "3D Builder" ở sidebar trái) — khác 2 nút kia (đổi
                        promptMediaTab tại chỗ), nút này rời hẳn trang hiện tại nên dùng router.push. */}
                    <button
                      type="button"
                      onClick={() => router.push("/3d-builder")}
                      className="px-4 py-2.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      3D Builder
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handlePromptCreate()}
                    disabled={storyRunning}
                    style={{ boxShadow: "0 0 32px -3px rgba(217,70,239,0.8)" }}
                    className="rounded-2xl border-2 border-fuchsia-500 bg-fuchsia-500/20 py-2.5 text-base font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {storyRunning ? "Đang tạo..." : "Tạo"}
                  </button>
                  {/* SỬA (phản hồi thật user: "để tránh bị kẹt khi đang tạo khiến app không xoá được" --
                      trước đây nút "Hủy" (handleCancelStoryVideo) đã viết sẵn nhưng CHƯA TỪNG được gắn vào
                      JSX nào -- khi request treo (mạng chậm, server không phản hồi...), khách không có
                      cách nào thoát khỏi trạng thái "Đang tạo..." ngoài tải lại trang. Luôn hiện nút này
                      khi storyRunning, không chỉ ẩn/disable chờ xong. */}
                  {storyRunning && (
                    <button
                      type="button"
                      onClick={() => handleCancelStoryVideo()}
                      disabled={storyCancelling}
                      className="rounded-2xl border-2 border-zinc-500 bg-zinc-700 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {storyCancelling ? "Đang hủy..." : "Hủy"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {promptMediaTab !== "video" && (
            // SỬA (phản hồi thật user: "viền xám đâu" — hoá ra phạm vi đúng là NGƯỢC lại: viền xám cần
            // HIỆN khi isImageGalleryOverlay (đang mở dự án + tab hình ảnh, đã có ảnh), không phải ẩn ở
            // đó — chỉ ẩn ở tab hình ảnh lúc CHƯA mở dự án (nơi chưa từng có viền này).
            // SỬA (phản hồi thật user: "toàn bộ khối prompt thành màu đen") — bg-zinc-700 -> đen.
            // SỬA tiếp (phản hồi thật user: "bo góc thế này đừng bo tròn quá") — rounded-[44px] -> rounded-2xl
            // (bo nhẹ hơn hẳn, không còn cong tròn như viên thuốc).
            <div className={`flex flex-col gap-2 rounded-2xl border border-zinc-500 bg-black p-3 ${isImageGalleryOverlay ? "mx-[60px]" : ""}`}>
              {/* SỬA (phản hồi thật user: phác thảo lại bố cục tab "hình ảnh" thành 2 CỘT — trái gộp chung
                  toolbar + ô prompt thành 1 khối liền mạch, phải tách riêng nút hình-ảnh/video (xếp dọc)
                  và nút Tạo thành 2 khối nhỏ riêng biệt, bo góc đầy đủ) — thay thế hẳn bố cục cũ (2 khối
                  xếp chồng theo chiều dọc, tab toggle nằm ngang bên trong khối 1) bằng flex-row 2 cột. */}
              <div className="flex items-start gap-3">
                {/* CỘT TRÁI — toolbar (character/camera/màu sắc/model...) + ảnh đã gắn + ô prompt. SỬA
                    (phản hồi thật user: "cho thanh công cụ và prompt và các nút bên cột phải thành 1
                    khối") — bỏ hẳn nền/bo góc RIÊNG của cột này (trước là bg-zinc-800 rounded-[32px], tạo
                    cảm giác "khối trong khối") — giờ nằm trực tiếp trên nền zinc-700 của khối ngoài cùng,
                    cả thanh công cụ/prompt/2 nút cột phải đọc thành ĐÚNG 1 khối duy nhất. */}
                <div ref={promptLeftColRef} className="flex min-w-0 flex-1 flex-col gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setPickerModal({ defaultTab: "reference", forMention: true })}
                    className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                    title="Chèn @mention nhân vật từ kho tham chiếu"
                  >
                    character
                  </button>
                  <button
                    type="button"
                    onClick={() => setCameraModalOpen(true)}
                    className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="#22d3ee" strokeWidth="1.5" className="h-4 w-4 shrink-0">
                      <rect x="3" y="7" width="18" height="13" rx="2" />
                      <path d="M8 7l2-3h4l2 3" />
                      <circle cx="12" cy="13.5" r="3.2" />
                    </svg>
                    camera
                  </button>
                  <button
                    type="button"
                    onClick={() => setColorModalOpen(true)}
                    className="flex items-center gap-1.5 rounded-full px-3 py-0.5 text-base text-zinc-200 hover:bg-zinc-700"
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0">
                      <circle cx="12" cy="12" r="9" fill="none" stroke="#22d3ee" strokeWidth="1.5" />
                      <path d="M12 3a9 9 0 0 1 9 9h-9z" fill="#22d3ee" />
                    </svg>
                    màu sắc
                  </button>

                  {/* Cụm "+/model/1080/tỉ lệ" — chuyển từ khối 2 lên đây theo yêu cầu (gộp chung vào
                      khối viền tím trên cùng với character/camera/màu sắc, không nằm ở khối ô prompt
                      bên dưới nữa). */}
                  <button
                    type="button"
                    onClick={() => setPickerModal({ defaultTab: "upload", forMention: false })}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-700 text-base text-zinc-200 hover:bg-zinc-600"
                    title="Tải ảnh lên"
                  >
                    +
                  </button>

                  <div className="flex items-center gap-2 rounded-full border border-zinc-600 p-1">
                    {storyImageModels.length > 0 ? (
                      <select
                        value={storyImageModelKey ?? ""}
                        onChange={(e) => {
                          const nextKey = e.target.value || null;
                          setStoryImageModelKey(nextKey);
                          // Cảnh báo nhẹ thay vì ép ngược -- xem chú thích ở useEffect phía trên.
                          if (storyLocationReferenceMaskUrl) {
                            const next = storyImageModels.find((m) => m.key === nextKey);
                            if (next && next.model !== "fal-ai/gpt-image-2/edit") {
                              setCreateToast("Model này không hỗ trợ mask vị trí — vị trí đã đánh dấu sẽ bị bỏ qua");
                              setTimeout(() => setCreateToast(null), 4000);
                            }
                          }
                        }}
                        className="h-9 rounded-full bg-zinc-700 px-3 text-xs text-zinc-200 outline-none"
                      >
                        <option value="">model</option>
                        {storyImageModels.map((m) => (
                          <option key={m.key} value={m.key}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="flex h-9 items-center rounded-full bg-zinc-700 px-3 text-xs text-zinc-400">model</span>
                    )}

                    {/* SỬA (phản hồi thật user: "thiết lập chức năng [chọn độ phân giải]" — storyResolutionKey
                        đã có sẵn, được gửi lên server khi tạo ảnh, nhưng UI trước chỉ hiện <span> tĩnh,
                        khách không bấm chọn được gì cả) — model nào có resolution_price_vnd (hiện chỉ GPT
                        Image 2 Edit, xem migration-story-video-gpt-image2-resolution.sql) mới hiện dropdown
                        thật; model không hỗ trợ (giá cố định, không theo độ phân giải) vẫn giữ nguyên
                        <span> tĩnh như cũ. */}
                    {(() => {
                      const currentImageModel = storyImageModels.find((m) => m.key === storyImageModelKey);
                      const resolutionOptions = currentImageModel?.resolution_price_vnd;
                      const selectedResolutionKey = storyResolutionKey ?? Object.keys(resolutionOptions ?? {})[0];
                      const selectedPriceVnd = resolutionOptions?.[selectedResolutionKey];
                      return resolutionOptions ? (
                        <select
                          value={selectedResolutionKey}
                          onChange={(e) => setStoryResolutionKey(e.target.value)}
                          title={selectedPriceVnd != null ? `${selectedPriceVnd.toLocaleString("vi-VN")}đ` : undefined}
                          className="h-9 rounded-full bg-zinc-700 px-3 text-xs text-zinc-200 outline-none"
                        >
                          {Object.entries(resolutionOptions).map(([key, priceVnd]) => (
                            <option key={key} value={key} title={`${priceVnd.toLocaleString("vi-VN")}đ`}>
                              {key}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="flex h-9 items-center rounded-full bg-zinc-700 px-3 text-xs text-zinc-400">{storyResolutionKey ?? "1080"}</span>
                      );
                    })()}

                    <select
                      value={storyAspectRatio}
                      onChange={(e) => setStoryAspectRatio(e.target.value)}
                      className="h-9 rounded-full bg-zinc-700 px-3 text-xs text-zinc-200 outline-none"
                    >
                      {["16:9", "9:16", "1:1"].map((ratio) => (
                        <option key={ratio} value={ratio}>
                          {ratio}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* SỬA (phản hồi thật user: "tạo 1 đường viền mờ dưới các thanh công cụ để ngăn cách với
                    viết prompt, ở cả 2 tab") — đường kẻ mờ phân cách hàng chip công cụ khỏi phần ô prompt
                    bên dưới. */}
                <div className="h-px bg-zinc-800" />

                {promptImages.length > 0 && (
                  // SỬA (phản hồi thật user: "không cần co lại, bỏ giới hạn đó đi, cứ để kích thước đúng
                  // như bên chưa có ảnh trong ô prompt") — gắn ref vào đúng khối NÀY (hàng thumbnail ảnh
                  // đã gắn) để trừ riêng chiều cao của nó ra khỏi công thức tính khoảng trống cho lưới
                  // (xem promptImagesRowRef trong effect ResizeObserver) -- nhờ vậy lưới ảnh LUÔN tính
                  // như thể khối prompt KHÔNG có hàng ảnh này, dù có gắn ảnh hay không, kích thước ô lưới
                  // không còn co lại theo nữa.
                  <div ref={promptImagesRowRef} className="flex flex-wrap gap-2">
                    {/* SỬA (phản hồi thật user: "tên ... không xuất hiện ... chỉ cần trỏ chuột và nhấp
                        vào là tên hiện ra ngay chỗ đang viết prompt") — nhãn @element_id hiện dưới mỗi
                        ảnh đã gắn (nếu đến từ kho tham chiếu, có elementId); bấm vào nhãn mới chèn
                        @mention vào đúng vị trí con trỏ trong ô prompt — gắn ảnh KHÔNG còn tự động chèn
                        mention nữa (xem ReferencePickerModal.handlePickElement), đây là bước chủ động
                        riêng. */}
                    {promptImages.map((url, i) => (
                      <div key={i} className="flex w-14 flex-col items-center gap-1">
                        <div
                          role="button"
                          onClick={() => setZoomedPromptImage(url)}
                          className="group relative h-14 w-14 cursor-pointer overflow-hidden rounded-lg border border-zinc-700"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={url} alt="" className="h-full w-full object-cover" />
                          <span
                            role="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removePromptImage(url, i);
                            }}
                            title="Xoá"
                            className="absolute right-1 top-1 hidden rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] text-white hover:bg-red-600 group-hover:flex"
                          >
                            ✕
                          </span>
                        </div>
                        {promptImageMeta[url]?.elementId && (
                          <button
                            type="button"
                            onClick={() => insertMentionAtCursor(promptImageMeta[url].elementId)}
                            className="w-full truncate text-center text-[10px] text-zinc-400 hover:text-fuchsia-400"
                            title={`Bấm để chèn @${promptImageMeta[url].elementId} vào prompt — ${promptImageMeta[url].name}`}
                          >
                            @{promptImageMeta[url].elementId}
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => setPickerModal({ defaultTab: "upload", forMention: false })}
                      title="Thêm ảnh"
                      className="flex h-14 w-14 items-center justify-center rounded-lg border border-dashed border-zinc-600 text-lg text-zinc-400 hover:border-zinc-400 hover:text-zinc-200"
                    >
                      +
                    </button>
                  </div>
                )}

                <textarea
                  ref={promptTextareaRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="viết prompt"
                  rows={2}
                  className="w-full resize-none bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                />
                </div>

                {/* CỘT PHẢI — 2 khối nhỏ riêng biệt, bo góc: nút hình-ảnh/video (xếp DỌC thay vì ngang)
                    ở trên, nút Tạo/Hủy ở dưới. */}
                <div ref={promptRightColRef} className="flex w-36 shrink-0 flex-col gap-3">
                  {/* SỬA (phản hồi thật user: "cho màu nền khối này thành màu đen") — bg-zinc-700 -> đen. */}
                  <div
                    className="flex flex-col overflow-hidden rounded-2xl border border-fuchsia-500/60 bg-black"
                    style={{ boxShadow: "0 0 10px -2px rgba(217,70,239,0.6)" }}
                  >
                    <button type="button" className="bg-zinc-200 px-4 py-2.5 text-sm font-medium text-zinc-900">
                      hình ảnh
                    </button>
                    <div className="h-px bg-zinc-700" />
                    <button
                      type="button"
                      onClick={() => setPromptMediaTab("video")}
                      className="px-4 py-2.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      video
                    </button>
                    <div className="h-px bg-zinc-700" />
                    {/* SỬA (phản hồi thật user: "trong tab hình ảnh cũng vậy" — mirror đúng nút "3D
                        Builder" vừa thêm ở tab video, cùng điều hướng /3d-builder. */}
                    <button
                      type="button"
                      onClick={() => router.push("/3d-builder")}
                      className="px-4 py-2.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      3D Builder
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handlePromptImageCreate}
                    disabled={storyRunning}
                    style={{ boxShadow: "0 0 32px -3px rgba(217,70,239,0.8)" }}
                    className="rounded-2xl border-2 border-fuchsia-500 bg-fuchsia-500/20 py-2.5 text-base font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {storyRunning ? "Đang tạo..." : "Tạo"}
                  </button>
                  {/* Mirror đúng nút "Hủy" đã thêm cho handlePromptCreate -- cùng cờ storyRunning, cùng
                      rủi ro treo. */}
                  {storyRunning && (
                    <button
                      type="button"
                      onClick={() => handleCancelStoryVideo()}
                      disabled={storyCancelling}
                      className="rounded-2xl border-2 border-zinc-500 bg-zinc-700 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {storyCancelling ? "Đang hủy..." : "Hủy"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
          </div>

          {createToast && <p className="mt-3 text-center text-xs text-amber-400">{createToast}</p>}

          {/* Khu vực tiến trình/kết quả — hiện ngay dưới prompt bar sau khi bấm "tạo". */}
          {/* SỬA (phản hồi thật user: "trạng thái đang xử lý phải hiện NGAY TRONG ô phân cảnh đầu tiên,
              không phải khung chữ riêng bên dưới" + sau đó "xóa khối này đi" chỉ thẳng vào khối
              storyError "Đã dừng theo yêu cầu của bạn") — khi đang ở lưới dự án (isImageGalleryOverlay),
              ẩn hẳn khối rời này (storyRunning LẪN storyError) -- ô lưới đã/sẽ tự phản ánh đúng trạng
              thái (xem renderProjectJobTile, nhánh "cancelled" mới thêm bên dưới + loadProjectJobs() gọi
              lại sau khi hủy trong handleCancelStoryVideo). Lỗi validate chặn TRƯỚC KHI job được tạo (vd
              "cần ít nhất 1 ảnh nhân vật") đã dùng createToast riêng (xem handlePromptCreate), không
              phụ thuộc khối storyError này. */}
          {((storyRunning && !isImageGalleryOverlay) || storyResult) && (
            <div ref={storyResultRef} className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
              {storyRunning && !isImageGalleryOverlay && (
                <div className="flex items-center justify-center gap-3 py-6 text-sm text-zinc-300">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-600 border-t-amber-400" />
                  <span>{storyStatusText ?? "Đang xử lý..."}</span>
                </div>
              )}

              {!storyRunning && storyResult && (
                <div className="flex flex-col items-center gap-3">
                  <video
                    src={storyResult}
                    controls
                    className="max-h-[480px] w-full max-w-sm rounded-xl bg-black"
                  />
                  <a
                    href={storyResult}
                    download
                    className="rounded-full bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                  >
                    Tải video
                  </a>
                </div>
              )}
            </div>
          )}

          {/* SỬA (phản hồi thật user: "tạo xong không biết kết quả lưu vào đâu") — phát hiện qua rà code:
              handleContinueToScenes/handleContinueToImages/handleContinueToVideo và state storyStatus/
              storyScenes/storyScenePreviews/storyCharacterSheetUrl vẫn hoạt động đầy đủ ở backend, NHƯNG
              khi giao diện được làm lại theo kiểu "Higgsfield-style prompt-bar" (commit cb6d361), toàn bộ
              khối JSX hiển thị preview Character/phân cảnh/ảnh phân cảnh + các nút "Tiếp tục chia cảnh"/
              "Tạo ảnh"/"Tạo video" bị XOÁ theo giao diện cũ, chỉ còn đúng khối hiện video cuối cùng
              (storyResult) ở trên — nghĩa là job vẫn chạy và lưu đúng trong Supabase, nhưng khách KHÔNG
              CÓ CÁCH NÀO xem hay bấm tiếp qua giao diện mới, y hệt triệu chứng "không cuộn được" anh gặp.
              Thêm lại đúng 3 khối hiển thị + nút bấm tiếp, tối giản cho hợp giao diện mới. */}
          {/* SỬA (phản hồi thật user: "khối này là khối gì bỏ nó đi" — khung rỗng hiện ra khi job đang ở
              các bước generating_images/generating_videos/stitching...) — điều kiện cũ chỉ loại trừ
              "done", không loại trừ hết các trạng thái KHÁC 3 nhánh bên trong thật sự xử lý (nhất là từ
              khi tab "video" bỏ dừng ở "images_ready", status tiến thẳng qua generating_videos/stitching
              mà không khớp nhánh nào) — liệt kê đúng 3 trạng thái CÓ nội dung hiện ra thay vì loại trừ. */}
          {/* SỬA (phản hồi thật user: nút "Tạo ảnh"/"Hủy" cho status "scenes_ready" giờ đã chuyển hẳn
              vào trong ô lưới (xem renderProjectJobTile) khi đang ở lưới dự án -- khung rời này không
              cần hiện lại nữa trong trường hợp đó, tránh trùng 2 nút cùng chức năng ở 2 nơi. */}
          {/* SỬA tiếp (phản hồi thật user: "tại sao lại có khối này" chỉ vào khung nổi "Ảnh đã xong" +
              nút "Tải ảnh" đè lên lưới) — cùng lý do: ô lưới (status "done") đã tự hiện đúng ảnh thật rồi
              (bấm vào để phóng to), khung rời này chỉ dư thừa/trùng lặp khi đang ở lưới dự án. */}
          {!storyRunning &&
            !storyResult &&
            !storyError &&
            (storyStatus === "character_ready" ||
              (storyStatus === "scenes_ready" && !isImageGalleryOverlay) ||
              (storyStatus === "images_ready" && storyQuickImageMode && !isImageGalleryOverlay)) && (
            <div className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
              {storyStatus === "character_ready" && storyCharacterSheetUrl && (
                <div className="flex flex-col items-center gap-3">
                  <p className="text-sm text-zinc-300">Ảnh nhân vật đã tạo xong — xem và bấm tiếp để chia cảnh.</p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={storyCharacterSheetUrl} alt="" className="max-h-[360px] rounded-xl" />
                  {/* SỬA (phản hồi thật user: "không có nút hủy" chỉ vào đúng khối này) — mốc
                      "character_ready" trước đây chỉ có "Tiếp tục chia cảnh", không có đường nào thoát
                      ra nếu khách không muốn chia cảnh tiếp. Thêm nút Hủy ngay cạnh, dùng chung
                      handleCancelStoryVideo (đã sửa để hủy được cả mốc character_ready — xem
                      cancelStoryVideoJob trong lib/story-video.ts). */}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleContinueToScenes}
                      disabled={storyContinuingScenes || storyCancelling}
                      className="rounded-full border-2 border-fuchsia-500 bg-fuchsia-500/20 px-5 py-2 text-sm font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {storyContinuingScenes ? "Đang xử lý..." : "Tiếp tục chia cảnh"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCancelStoryVideo()}
                      disabled={storyContinuingScenes || storyCancelling}
                      className="rounded-full border-2 border-zinc-500 bg-zinc-700 px-5 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {storyCancelling ? "Đang hủy..." : "Hủy"}
                    </button>
                  </div>
                </div>
              )}

              {storyStatus === "scenes_ready" && (
                <div className="flex flex-col items-center gap-3">
                  <p className="text-sm text-zinc-300">
                    Đã chia {storyScenePreviews?.length ?? 0} phân cảnh (xem miễn phí, chưa tốn credit) — bấm "Tạo ảnh" để AI vẽ ảnh thật cho từng cảnh.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleContinueToImages()}
                      disabled={storyContinuingImages || storyCancelling}
                      className="rounded-full border-2 border-fuchsia-500 bg-fuchsia-500/20 px-5 py-2 text-sm font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {storyContinuingImages ? "Đang xử lý..." : "Tạo ảnh"}
                    </button>
                    {/* SỬA (phản hồi thật user: "không có nút hủy" ở mốc tương tự character_ready) —
                        trước đây nút Hủy chỉ hiện TRONG LÚC đang bấm "Tạo ảnh" (storyContinuingImages,
                        chỉ reset cờ client vì lúc đó chưa có job con nào phía server) -- giờ luôn hiện,
                        gọi thẳng handleCancelStoryVideo để hủy HẲN job đang dừng ở mốc "đã chia cảnh" này
                        (đã sửa để hủy được cả mốc scenes_ready -- xem cancelStoryVideoJob). */}
                    <button
                      type="button"
                      onClick={() => {
                        if (storyContinuingImages) {
                          setStoryContinuingImages(false);
                          setStoryError("Đã hủy theo yêu cầu của bạn");
                          return;
                        }
                        handleCancelStoryVideo();
                      }}
                      disabled={storyCancelling}
                      className="rounded-full border-2 border-zinc-500 bg-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {storyCancelling ? "Đang hủy..." : "Hủy"}
                    </button>
                  </div>
                </div>
              )}

              {/* SỬA (phản hồi thật user: "không cho ảnh phân cảnh hiện tại đây" — xoá hẳn bước dừng xem
                  trước này cho tab "video", xem chú thích autoVideo ở handlePromptCreate) — giờ CHỈ còn
                  hiện cho tab "hình ảnh" (storyQuickImageMode), vì đó là kết quả CUỐI của tab đó. Tab
                  "video" không bao giờ dừng ở "images_ready" nữa (autoVideo=true đi thẳng tới video) nên
                  nhánh "Tạo video" cũ không còn cần thiết, bỏ hẳn. */}
              {storyStatus === "images_ready" && storyQuickImageMode && storyScenes && (
                <div className="flex flex-col items-center gap-4">
                  <p className="text-sm text-zinc-300">Ảnh đã xong.</p>
                  <div className="grid w-full grid-cols-2 gap-3 sm:grid-cols-3">
                    {storyScenes
                      .filter((s) => !!s.imageUrl)
                      .map((s) => (
                        // SỬA (phản hồi thật user: "khung ảnh lộn xộn") — trước đây gắn cứng aspect-[9/16]
                        // bất kể storyAspectRatio khách đã chọn (vd 16:9), ép ảnh ngang vào khung dọc rồi
                        // object-cover cắt/méo trông lộn xộn. Giờ dùng đúng storyAspectRatio (mirror
                        // projectTileRatioNumber ở lưới "Dự án") qua inline style aspectRatio.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={s.id}
                          src={s.imageUrl as string}
                          alt=""
                          style={{ aspectRatio: storyAspectRatio === "16:9" ? "16/9" : storyAspectRatio === "9:16" ? "9/16" : "1/1" }}
                          className="w-full rounded-xl object-cover"
                        />
                      ))}
                  </div>
                  {storyScenes[0]?.imageUrl && (
                    <a
                      href={storyScenes[0].imageUrl}
                      download
                      className="rounded-full bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                    >
                      Tải ảnh
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
          </div>

        </div>
      </main>

      {/* Khung xem trước phóng to cho ảnh trong gallery "Dự án" — xem chú thích ở nút mở nó phía trên. */}
      {storyQuickZoomUrl && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/80 p-6"
          onClick={() => setStoryQuickZoomUrl(null)}
        >
          {/* SỬA (phản hồi thật user: "khi ảnh phóng to nhấp vào không thu nhỏ được") — bỏ
              stopPropagation, bấm vào CHÍNH ảnh cũng đóng khung xem trước luôn, không chỉ bấm ra
              ngoài/nút X mới đóng được. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={storyQuickZoomUrl} alt="" className="max-h-full max-w-full rounded-xl object-contain" />
          <button
            type="button"
            onClick={() => setStoryQuickZoomUrl(null)}
            className="absolute right-6 top-6 rounded-full bg-black/60 p-2 text-xl text-white hover:bg-black/80"
            aria-label="Đóng"
          >
            ✕
          </button>
        </div>
      )}

      {pickerModal && (
        // SỬA (phản hồi thật user: "nhưng khi vào thì vào mục ảnh tham khảo mà" — bấm "+" rồi chọn 1
        // phần tử từ tab "Hình ảnh tham chiếu" bên trong modal vẫn phải được chèn @mention, vì đó là
        // phần tử có tên thật trong kho, không phải ảnh tải thô — không còn phụ thuộc nút nào mở modal
        // nữa, luôn truyền onInsertMention; chỉ còn việc TỰ ĐÓNG modal là khác nhau theo
        // pickerModal.forMention (giữ nguyên trải nghiệm cũ: "+" cho chọn nhiều ảnh liên tiếp).
        <ReferencePickerModal
          defaultTab={pickerModal.defaultTab}
          onClose={() => setPickerModal(null)}
          compressImageFile={compressImageFile}
          uploadImage={uploadOutfitSwapImage}
          onAddImages={(urls) => setPromptImages((prev) => [...prev, ...urls])}
          onAddElementMeta={(items) =>
            setPromptImageMeta((prev) => {
              const next = { ...prev };
              for (const it of items) next[it.url] = { type: it.type, name: it.name, elementId: it.elementId };
              return next;
            })
          }
          closeOnPick={pickerModal.forMention}
          selectedUrls={promptImages}
        />
      )}

      {/* Modal xác nhận xoá dự án — 2 lựa chọn rõ ràng thay vì confirm() 1 nút, vì mức rủi ro khác hẳn
          nhau (chỉ xoá nhãn = an toàn, xoá cả nội dung = vĩnh viễn, giải phóng dung lượng thật). */}
      {confirmDeleteProject && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
          onClick={() => !deletingProject && setConfirmDeleteProject(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-zinc-700 bg-zinc-900 p-6 text-zinc-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-2 text-base font-semibold">Xoá dự án "{confirmDeleteProject.name}"?</h3>
            <p className="mb-5 text-sm text-zinc-400">
              Chọn cách xoá — "Xoá cả nội dung bên trong" xoá luôn ảnh/video thật đã tạo trong dự án, vĩnh viễn, không
              hoàn tác được.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={deletingProject}
                onClick={() => confirmDeleteProjectAction(false)}
                className="w-full rounded-full border border-zinc-600 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
              >
                Chỉ xoá nhãn (giữ nguyên ảnh/video)
              </button>
              <button
                type="button"
                disabled={deletingProject}
                onClick={() => confirmDeleteProjectAction(true)}
                className="w-full rounded-full border border-red-500/60 bg-red-500/10 py-2.5 text-sm font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-60"
              >
                {deletingProject ? "Đang xoá..." : "Xoá cả nội dung bên trong"}
              </button>
              <button
                type="button"
                disabled={deletingProject}
                onClick={() => setConfirmDeleteProject(null)}
                className="w-full py-2 text-sm text-zinc-500 hover:text-zinc-300"
              >
                Huỷ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal "Dự án mới" — đặt tên dự án để gom nội dung tạo ở panel nhanh phía trên, xem
          onClick={() => setShowNewProjectModal(true)} ở nút "+ Dự án mới" trong sidebar. */}
      {showNewProjectModal && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
          onClick={() => setShowNewProjectModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-zinc-700 bg-zinc-900 p-6 text-zinc-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-5 flex items-center justify-between">
              <h3 className="text-lg font-semibold">Dự án mới</h3>
              <button
                type="button"
                onClick={() => setShowNewProjectModal(false)}
                className="rounded-full p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                aria-label="Đóng"
              >
                ✕
              </button>
            </div>
            <input
              type="text"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              placeholder="Dự án của tôi"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter" && !creatingProject) handleCreateProject();
              }}
              className="mb-4 w-full rounded-lg border border-zinc-700 bg-transparent px-3 py-2 text-center text-xl font-semibold text-zinc-100 placeholder:text-zinc-600 focus:border-fuchsia-500 focus:outline-none"
            />
            <div className="mb-4 flex justify-center">
              <button
                type="button"
                onClick={() => setNewProjectPrivate((v) => !v)}
                className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium ${
                  newProjectPrivate ? "bg-zinc-800 text-zinc-200" : "bg-zinc-800/50 text-zinc-500"
                }`}
              >
                🔒 Dự án tư nhân
              </button>
            </div>
            {newProjectError && <div className="mb-3 text-center text-sm text-red-400">{newProjectError}</div>}
            <button
              type="button"
              onClick={handleCreateProject}
              disabled={creatingProject}
              className="w-full rounded-full border-2 border-fuchsia-500 bg-fuchsia-500/20 py-3 text-base font-semibold text-white hover:bg-fuchsia-500/30 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {creatingProject ? "Đang tạo..." : "Tạo nên"}
            </button>
          </div>
        </div>
      )}

      {cameraModalOpen && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
          onClick={() => setCameraModalOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-700 bg-zinc-800 text-zinc-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
              <h3 className="text-base font-semibold">Máy ảnh</h3>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setPromptCameraBody(null);
                    setPromptCameraLens(null);
                    setPromptCameraAperture(null);
                  }}
                  className="rounded-full bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Đặt lại tất cả
                </button>
                <button
                  onClick={() => setCameraModalOpen(false)}
                  className="rounded-full p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1">
              {/* Sidebar — "Sự chuyển động" (camera movement) chưa làm ở đợt này, chỉ để chỗ. */}
              <div className="w-44 shrink-0 border-r border-zinc-800 p-3">
                <div className="flex items-center justify-between rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium">
                  <span className="flex items-center gap-2">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-4 w-4">
                      <rect x="3" y="7" width="18" height="12" rx="2" />
                      <circle cx="12" cy="13" r="3.5" />
                    </svg>
                    Cài đặt
                  </span>
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                </div>
                <div className="mt-1 flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-zinc-500" title="Sắp ra mắt">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-4 w-4">
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                  Sự chuyển động
                </div>
              </div>

              <div className="grid flex-1 grid-cols-3 gap-4 overflow-y-auto p-5">
                {(
                  [
                    { title: "MÁY ẢNH", presets: CAMERA_BODY_PRESETS, selected: promptCameraBody, onSelect: setPromptCameraBody },
                    { title: "THẤU KÍNH", presets: CAMERA_LENS_PRESETS, selected: promptCameraLens, onSelect: setPromptCameraLens },
                    { title: "KHẨU ĐỘ", presets: CAMERA_APERTURE_PRESETS, selected: promptCameraAperture, onSelect: setPromptCameraAperture },
                  ] as const
                ).map((col) => (
                  <div key={col.title}>
                    <p className="mb-3 text-center text-[11px] font-semibold tracking-wide text-zinc-500">{col.title}</p>
                    <div className="flex flex-col gap-3">
                      {col.presets.map((p) => {
                        const isSelected = col.selected === p.key;
                        return (
                          <button
                            key={p.key}
                            type="button"
                            onClick={() => col.onSelect(isSelected ? null : p.key)}
                            className={`flex flex-col items-center gap-2 rounded-2xl border-2 px-2 py-4 ${
                              isSelected ? "border-white bg-zinc-900" : "border-transparent bg-zinc-900/60 hover:bg-zinc-900"
                            }`}
                          >
                            <span className={isSelected ? "text-white" : "text-zinc-500"}>{p.icon}</span>
                            <span className={`text-center text-[11px] font-medium leading-tight ${isSelected ? "text-white" : "text-zinc-500"}`}>
                              {p.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {colorModalOpen && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
          onClick={() => setColorModalOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-zinc-700 bg-zinc-800 text-zinc-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
              <h3 className="text-base font-semibold">Bảng màu</h3>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setPromptColorPalette(null)}
                  className="rounded-full bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Đặt lại
                </button>
                <button
                  onClick={() => setColorModalOpen(false)}
                  className="rounded-full p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 overflow-y-auto p-5 sm:grid-cols-3">
              {COLOR_PALETTE_PRESETS.map((p) => {
                const isSelected = promptColorPalette === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setPromptColorPalette(isSelected ? null : p.key)}
                    className={`flex flex-col items-center gap-2 rounded-2xl border-2 p-3 ${
                      isSelected ? "border-white bg-zinc-900" : "border-transparent bg-zinc-900/60 hover:bg-zinc-900"
                    }`}
                  >
                    <span className="flex h-12 w-full overflow-hidden rounded-lg">
                      {p.swatches.map((c, i) => (
                        <span key={i} className="h-full flex-1" style={{ background: c }} />
                      ))}
                    </span>
                    <span className={`text-center text-xs font-medium leading-tight ${isSelected ? "text-white" : "text-zinc-400"}`}>
                      {p.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {lightModalOpen && (
        <LightSphereModal initial={promptLights} onClose={() => setLightModalOpen(false)} onApply={(settings) => setPromptLights(settings)} />
      )}

      {zoomedPromptImage &&
        (() => {
          const meta = promptImageMeta[zoomedPromptImage];
          const characters = promptImages
            .filter((u) => u !== zoomedPromptImage && promptImageMeta[u]?.type === "character")
            .slice(0, 5); // giới hạn 5 nhân vật — xem mục 18.4 kế hoạch đã lưu
          // SỬA (phản hồi thật user): trước đây bắt buộc phải có sẵn ≥1 nhân vật mới cho mở khung này —
          // nhưng khách muốn dựng khối 3D (địa hình) TRƯỚC, rồi mới gắn/chỉnh vị trí nhân vật SAU, không
          // cần ép thứ tự ngược lại. Bỏ điều kiện characters.length > 0 — chỉ cần đúng ảnh địa điểm.
          const isLocationEditor = meta?.type === "location";
          const assignments = locationPositions[zoomedPromptImage] ?? {};
          const activeChar = positionEditorActiveChar && characters.includes(positionEditorActiveChar) ? positionEditorActiveChar : characters[0];
          const blockoutForImage = locationBlockout[zoomedPromptImage];
          const show3DPanel = !!blockoutForImage?.depthImageUrl || Object.keys(assignments).length > 0 || testPoints.length > 0;

          function handlePlaceMarker(e: React.MouseEvent<HTMLDivElement>) {
            if (!isLocationEditor) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const x = (e.clientX - rect.left) / rect.width;
            const y = (e.clientY - rect.top) / rect.height;
            if (testMarkMode) {
              setTestPoints((prev) => [...prev, { x, y }]);
              return;
            }
            if (!activeChar) return;
            const imgKey = zoomedPromptImage as string;
            const charKey = activeChar;
            const newPos = { x, y };
            setLocationPositions((prev) => ({
              ...prev,
              [imgKey]: { ...(prev[imgKey] ?? {}), [charKey]: newPos },
            }));
          }

          return (
            <div
              className="fixed inset-0 z-[10000] flex items-center justify-center p-6"
              onClick={() => setZoomedPromptImage(null)}
            >
              <div
                className={`relative flex max-h-full flex-col gap-3 ${
                  isLocationEditor ? "w-full max-w-[92vw] rounded-2xl border border-zinc-700 bg-zinc-800 p-4 xl:max-w-7xl" : "max-w-3xl"
                }`}
                onClick={isLocationEditor ? (e) => e.stopPropagation() : undefined}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoomedPromptImage(null);
                  }}
                  title="Đóng"
                  className="absolute -right-2 -top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-zinc-900 text-sm text-white shadow hover:bg-zinc-700"
                >
                  ✕
                </button>
                {isLocationEditor && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-zinc-300">
                      {characters.length > 0
                        ? "Chọn vị trí đứng — bấm chọn nhân vật rồi bấm vào ảnh:"
                        : "Chưa có nhân vật nào gắn kèm — vẫn dựng được khối 3D địa hình, gắn thêm nhân vật sau để chọn vị trí."}
                    </span>
                    {characters.map((u, i) => {
                      const color = POSITION_MARKER_COLORS[i % POSITION_MARKER_COLORS.length];
                      const placed = !!assignments[u];
                      const active = activeChar === u;
                      return (
                        <button
                          key={u}
                          type="button"
                          onClick={() => setPositionEditorActiveChar(u)}
                          className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-sm font-medium"
                          style={{
                            borderColor: color,
                            backgroundColor: active ? `${color}30` : "transparent",
                            color: active ? color : "#d4d4d8",
                          }}
                        >
                          <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
                          {promptImageMeta[u]?.name || "Nhân vật"}
                          {placed && " ✓"}
                        </button>
                      );
                    })}
                    <span className="mx-1 h-5 w-px bg-zinc-600" />
                    <button
                      type="button"
                      onClick={() => setTestMarkMode((v) => !v)}
                      className={`rounded-full border px-2.5 py-1 text-sm font-medium ${
                        testMarkMode ? "border-red-500 bg-red-500/20 text-red-400" : "border-zinc-600 text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      📍 Đánh dấu điểm test{testMarkMode ? " (đang bật)" : ""}
                    </button>
                    {testPoints.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setTestPoints([])}
                        className="rounded-full border border-zinc-600 px-2.5 py-1 text-sm font-medium text-zinc-400 hover:text-zinc-200"
                      >
                        Xoá điểm test
                      </button>
                    )}
                  </div>
                )}
                {/* Hiện trực tiếp tọa độ x/y (0-1) đã lưu cho MỖI nhân vật trên ảnh địa điểm này -- để
                    khách/dev đọc trực tiếp trên màn hình ngay lúc đánh dấu, không cần mở DevTools
                    Console (phản hồi thật user: "anh lưu vị trí thì em phải biết tọa độ rồi chứ"). */}
                {isLocationEditor && Object.keys(assignments).length > 0 && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-zinc-900/60 px-3 py-1.5 text-xs text-zinc-400">
                    {Object.entries(assignments).map(([u, pos]) => (
                      <span key={u}>
                        {promptImageMeta[u]?.name || "Nhân vật"}: x={pos.x.toFixed(3)}, y={pos.y.toFixed(3)}
                      </span>
                    ))}
                  </div>
                )}
                {/* Phương án A — 2 khung song song (2D trái, 3D phải), đồng bộ real-time — thay cho bản
                    tab-chuyển-qua-lại trước đó (user phản hồi không thấy/khó nhận ra). Khung 3D hiện khi
                    đã có địa hình (depthImageUrl) HOẶC đã có ít nhất 1 vị trí nhân vật — không bắt buộc
                    phải có nhân vật trước mới dựng được địa hình (phản hồi thật user). Trên màn hẹp tự
                    xếp chồng (grid-cols-1) nhờ lg:grid-cols-2. */}
                <div className={isLocationEditor ? `grid gap-3 ${show3DPanel ? "lg:grid-cols-[1fr_1.3fr]" : ""}` : ""}>
                  {/* Bọc ảnh 2D + cụm nút "Dựng khối 3D"/"Dựng lại" chung 1 div -- để cả 2 nằm cùng 1 CỘT
                      của grid 2 cột (self-start giữ cho cột này không bị kéo cao theo khung 3D bên cạnh,
                      xem SỬA bên dưới). Nếu không bọc, 2 div con trực tiếp của grid.cols-2 sẽ tự chia mỗi
                      div 1 cột khác nhau, đẩy cụm nút ra NGANG hàng khung 3D thay vì nằm dưới ảnh. */}
                  <div className={isLocationEditor ? "flex flex-col self-start" : ""}>
                  <div
                    // SỬA (phản hồi thật user — test điểm 5 rơi ra NGOÀI ảnh, lộ ra toạ độ MỌI điểm bị
                    // tính sai): CSS Grid mặc định kéo giãn item con cho bằng chiều cao cả hàng
                    // (align-items: stretch) — khung 3D bên cạnh cao hơn hẳn ảnh 2D (sau khi phóng to
                    // khung 3D), nên khung ảnh 2D này bị kéo cao hơn ẢNH THẬT bên trong nó, trong khi
                    // handlePlaceMarker tính toạ độ % theo getBoundingClientRect() của chính div này —
                    // click ở đáy ảnh thật bị tính ra % nhỏ hơn 1 (ví dụ 0.65 thay vì ~0.98), lệch hẳn
                    // theo trục gần/xa. "self-start" giữ chiều cao div đúng bằng ảnh thật, không bị kéo
                    // giãn theo hàng grid nữa.
                    // SỬA (phản hồi thật user: muốn viền tím 3 cạnh trái/dưới/phải quanh ảnh 2D, khớp
                    // với viền tím vẽ quanh mép khối 3D — xem buildEdgeOutline trong
                    // LocationPositionStage3D.tsx) — giúp khách đối chiếu nhanh hướng nhìn giữa 2D/3D,
                    // không vẽ cạnh TRÊN (ứng với mép xa/đỉnh ảnh, không cần viền).
                    className={`relative self-start overflow-hidden rounded-lg ${
                      isLocationEditor ? "cursor-crosshair border-b-4 border-l-4 border-r-4 border-violet-500" : ""
                    }`}
                    onClick={isLocationEditor ? handlePlaceMarker : undefined}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={zoomedPromptImage}
                      alt=""
                      className={isLocationEditor ? "max-h-[65vh] w-full select-none object-contain" : "max-h-[75vh] max-w-full select-none object-contain"}
                      draggable={false}
                    />
                    {isLocationEditor &&
                      characters.map((u, i) => {
                        const pos = assignments[u];
                        if (!pos) return null;
                        const color = POSITION_MARKER_COLORS[i % POSITION_MARKER_COLORS.length];
                        return (
                          <div
                            key={u}
                            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                            style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
                            title={promptImageMeta[u]?.name}
                          >
                            <div className="rounded-full border-2 border-white" style={{ width: 16, height: 16, backgroundColor: color }} />
                          </div>
                        );
                      })}
                    {isLocationEditor &&
                      testPoints.map((p, i) => (
                        <div
                          key={i}
                          className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-red-500 text-[11px] font-bold text-white"
                          style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: 20, height: 20 }}
                        >
                          {i + 1}
                        </div>
                      ))}
                  </div>
                  {/* SỬA (phản hồi thật user: "cho nút dựng 3d và tạo lại lên sát dưới ảnh 2d") — trước
                      đây cụm nút này nằm ở CUỐI, dưới hẳn cả khung 3D bên phải (khung 3D cao hơn ảnh 2D
                      nhiều nên bị đẩy khuất xuống dưới màn hình) — giờ đặt ngay sát dưới ảnh 2D, trong
                      cùng cột, để luôn thấy được không cần cuộn. */}
                  {isLocationEditor &&
                    (() => {
                      const blockout = locationBlockout[zoomedPromptImage];
                      return (
                        <div className="flex flex-wrap items-center gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => handleBuildLocationBlockout(zoomedPromptImage)}
                            disabled={blockout?.status === "loading" || blockout?.status === "done"}
                            title="Phân tích ảnh để dựng khối 3D theo đúng những gì có trong ảnh — chỉ tốn phí nhỏ, gọi 1 lần/ảnh"
                            className="rounded-full border border-zinc-600 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-700 disabled:cursor-default disabled:opacity-70"
                          >
                            {blockout?.status === "loading"
                              ? "⏳ Đang dựng khối 3D..."
                              : blockout?.status === "done"
                                ? "✅ Đã dựng khối 3D"
                                : "🧱 Dựng khối 3D"}
                          </button>
                          {(blockout?.status === "done" || blockout?.status === "error") && (
                            <button
                              type="button"
                              onClick={() => handleRebuildLocationBlockout(zoomedPromptImage)}
                              disabled={locationBlockoutRebuilding}
                              title="Xoá khối 3D đã dựng và gọi lại AI từ đầu cho ảnh này"
                              className="rounded-full border border-zinc-600 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-700 disabled:cursor-default disabled:opacity-70"
                            >
                              {locationBlockoutRebuilding ? "⏳ Đang dựng lại..." : "🔁 Dựng lại"}
                            </button>
                          )}
                          {blockout?.status === "error" && <span className="text-xs text-red-400">{blockout.error}</span>}
                        </div>
                      );
                    })()}
                  {/* SỬA (phản hồi thật user: "khi chưa tạo 3D thì nút xem rõ ràng, khi đã tạo xong 3D nút
                      bị tụt xuống khó xem") — "Xác nhận vị trí" trước đây nằm NGOÀI cả grid 2 cột (dưới
                      cùng toàn khung), nên khi cột 3D cao hơn hẳn cột ảnh 2D, nút này bị đẩy xuống khuất
                      màn hình. Chuyển vào CÙNG cột với ảnh 2D (như cụm "Dựng khối 3D"/"Dựng lại" đã làm
                      trước đó) để luôn thấy ngay dưới ảnh, không phụ thuộc chiều cao cột 3D bên cạnh. */}
                  {isLocationEditor && (
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setZoomedPromptImage(null)}
                        className="rounded-full border-2 border-fuchsia-500 bg-fuchsia-500/20 px-4 py-2 text-sm font-medium text-white"
                      >
                        Xác nhận vị trí
                      </button>
                      {characters.length > 0 && (
                        <span className="text-xs text-zinc-400">
                          Đã đặt {Object.keys(assignments).length}/{characters.length} nhân vật
                        </span>
                      )}
                    </div>
                  )}
                  </div>
                  {isLocationEditor && show3DPanel && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs text-zinc-400">Xem 3D — kéo chuột để xoay:</span>
                      <LocationPositionStage3D
                        locationUrl={zoomedPromptImage}
                        characters={characters
                          .map((u, i) => ({
                            url: u,
                            name: promptImageMeta[u]?.name || "Nhân vật",
                            color: POSITION_MARKER_COLORS[i % POSITION_MARKER_COLORS.length],
                            pos: assignments[u],
                          }))
                          .filter(
                            (c): c is { url: string; name: string; color: string; pos: { x: number; y: number; rotationY?: number } } => !!c.pos
                          )
                          .map((c) => ({ url: c.url, name: c.name, color: c.color, x: c.pos.x, y: c.pos.y, rotationY: c.pos.rotationY }))}
                        depthImageUrl={locationBlockout[zoomedPromptImage]?.depthImageUrl}
                        groundMaskUrl={locationBlockout[zoomedPromptImage]?.groundMaskUrl}
                        horizonY={locationBlockout[zoomedPromptImage]?.horizonY ?? 0.5}
                        testPoints={testPoints}
                        onCharacterMove={(characterUrl, pos) => {
                          setLocationPositions((prev) => ({
                            ...prev,
                            [zoomedPromptImage as string]: {
                              ...(prev[zoomedPromptImage as string] ?? {}),
                              [characterUrl]: { ...pos, rotationY: prev[zoomedPromptImage as string]?.[characterUrl]?.rotationY },
                            },
                          }));
                        }}
                        onCharacterRotate={(characterUrl, rotationY) => {
                          setLocationPositions((prev) => {
                            const existing = prev[zoomedPromptImage as string]?.[characterUrl];
                            if (!existing) return prev; // chưa có vị trí x/y thì không có gì để gắn góc xoay vào
                            return {
                              ...prev,
                              [zoomedPromptImage as string]: {
                                ...(prev[zoomedPromptImage as string] ?? {}),
                                [characterUrl]: { ...existing, rotationY },
                              },
                            };
                          });
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}
