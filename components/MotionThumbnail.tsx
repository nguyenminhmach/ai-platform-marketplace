"use client";

// SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: "của họ là video chuyển động như trong lưới 3D" — thumbnail
// mỗi nút động tác bên panel Motions của tool mẫu là 1 VIDEO LẶP THẬT (nhân vật đang tự chạy động tác đó
// thu nhỏ), không phải ảnh tĩnh — xác nhận qua AskUserQuestion chọn cách 2: "render sống" (live) thay vì
// pre-render video/gif sẵn) — component này hiện 1 thumbnail <canvas> LUÔN chạy animation clip tương ứng,
// lặp vô hạn, y hệt khung 3D chính đang phát nhưng thu nhỏ.
//
// QUAN TRỌNG (bài học từ bug cũ đã gặp trong chính file LocationPositionStage3D.tsx: "quá nhiều WebGL
// context đang hoạt động cùng lúc" từng làm ĐEN MÀN HÌNH renderer chính — xem ghi chú lịch sử ở đó) — panel
// Motions có 8 nút, nếu MỖI nút tự tạo riêng 1 WebGLRenderer (8 context mới) cộng với các renderer đã có sẵn
// (renderer chính + preview camera + vòng xoay + compass góc) RẤT dễ chạm trần giới hạn context của trình
// duyệt (~16), nhất là khi ngăn kéo di động render DUPLICATE cùng nội dung (xem leftPanelBody dùng 2 chỗ).
// Giải pháp: CHỈ 1 WebGLRenderer dùng CHUNG cho mọi thumbnail cùng modelUrl (singleton theo modelUrl, xem
// getManager) — vòng lặp render LUÂN PHIÊN (round-robin) từng clip 1 vào renderer dùng chung đó, rồi
// "chép" kết quả (drawImage) sang đúng canvas 2D riêng của từng nút — mỗi canvas 2D không tốn thêm WebGL
// context nào cả, chỉ WebGLRenderer DUY NHẤT tốn 1 context bất kể có bao nhiêu thumbnail. Đánh đổi: mỗi
// thumbnail chỉ được "tới lượt" cập nhật 1 lần mỗi N khung hình (N = số thumbnail đang hiện), tốc độ animation
// trên thumbnail chậm hơn khung 3D chính vài lần — chấp nhận được, vẫn rõ ràng là "đang chuyển động", không
// còn là ảnh tĩnh nữa.
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";

const THUMB_RENDER_SIZE = 128; // độ phân giải render nội bộ (vuông) — canvas 2D đích co dãn theo CSS riêng.

const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath("/draco/");

type ClipEntry = {
  group: THREE.Group;
  mixer: THREE.AnimationMixer;
  lastUpdate: number;
  // Khung hình BIND POSE không đổi theo animation (xem ghi chú tương tự ở pickMannequinAt bên
  // LocationPositionStage3D.tsx) — tính 1 LẦN DUY NHẤT lúc tạo, dùng lại mãi, khỏi tính lại Box3 mỗi khung.
  center: THREE.Vector3;
  distance: number;
};

type Manager = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  template: THREE.Group | null;
  animations: THREE.AnimationClip[];
  readyPromise: Promise<void>;
  clips: Map<string, ClipEntry>;
  canvases: Map<string, Set<HTMLCanvasElement>>;
  order: string[];
  cursor: number;
};

const managers = new Map<string, Manager>();

function getManager(modelUrl: string): Manager {
  const existing = managers.get(modelUrl);
  if (existing) return existing;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(1);
  renderer.setSize(THUMB_RENDER_SIZE, THUMB_RENDER_SIZE);

  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.3));
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
  dirLight.position.set(1.5, 3, 2.5);
  scene.add(dirLight);

  // SỬA (phát hiện qua debug: model xbot-*.glb có kích thước BIND POSE rất nhỏ theo đơn vị world gốc của
  // chính file .glb — maxDim đo được chỉ ~0.02, trong khi near mặc định 0.1 > khoảng cách camera cần đứng
  // (~0.06) để lấy đủ khung hình, khiến TOÀN BỘ nhân vật rơi vào vùng bị cắt bởi near-plane, render ra
  // trống trơn (không lỗi gì, cứ im lặng không vẽ được). near/far cố định không work với mọi model có tỉ lệ
  // gốc khác nhau — đổi sang đặt near/far PROPORTIONAL theo đúng kích thước đo được của model (xem
  // updateCameraNearFar, gọi lại mỗi lần đổi model/khung hình), không phụ thuộc đơn vị world tuyệt đối.
  const camera = new THREE.PerspectiveCamera(30, 1, 0.001, 1000);

  const manager: Manager = {
    renderer,
    scene,
    camera,
    template: null,
    animations: [],
    readyPromise: Promise.resolve(),
    clips: new Map(),
    canvases: new Map(),
    order: [],
    cursor: 0,
  };

  manager.readyPromise = new Promise((resolve) => {
    const loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);
    loader.load(
      modelUrl,
      (gltf) => {
        manager.template = gltf.scene;
        manager.animations = gltf.animations;
        resolve();
      },
      undefined,
      () => resolve() // lỗi tải -> coi như không có template, thumbnail để trống thay vì vỡ cả panel
    );
  });

  function loop() {
    requestAnimationFrame(loop);
    if (manager.order.length === 0) return;
    const name = manager.order[manager.cursor % manager.order.length];
    manager.cursor += 1;
    const entry = manager.clips.get(name);
    const targets = manager.canvases.get(name);
    if (!entry || !targets || targets.size === 0) return;

    const now = performance.now();
    const delta = Math.min(0.1, (now - entry.lastUpdate) / 1000);
    entry.lastUpdate = now;
    entry.mixer.update(delta);

    // Dùng chung 1 scene cho mọi clip (đỡ tạo/huỷ scene liên tục) — chỉ hiện ĐÚNG group của clip đang tới
    // lượt render, ẩn hết các group khác để không lẫn hình trong cùng 1 khung hình.
    manager.clips.forEach((e, key) => {
      e.group.visible = key === name;
    });

    camera.position.set(entry.center.x, entry.center.y, entry.center.z + entry.distance);
    camera.lookAt(entry.center);
    // SỬA (phản hồi thật user, gửi ảnh mẫu: "Vẫy tay/Nhảy/Vỗ tay/Múa kiếm" hiện ra HÌNH VỠ VỤN, lấm tấm
    // nhiễu ở chỗ tay/chân chồng lên thân — trong khi "Đứng yên/Đi bộ/Chạy/Ngồi" vẫn nét bình thường) —
    // ROOT CAUSE: near/far camera đặt CỐ ĐỊNH RẤT RỘNG (0.001 → 1000) để "chắc chắn" không bị near-plane
    // cắt mất model dù model có tỉ lệ world gốc nào — nhưng tỉ lệ near:far quá lớn (1 triệu lần) làm depth
    // buffer (chỉ 24-bit) KHÔNG ĐỦ ĐỘ CHÍNH XÁC để phân biệt 2 bề mặt rất gần nhau (z-fighting) — những
    // động tác có tay/chân gập SÁT vào thân (vẫy tay, nhảy co chân, vỗ tay, vung kiếm) có nhiều cặp bề mặt
    // gần kề hơn hẳn so với dáng đứng/đi/chạy thẳng người, nên lộ rõ nhiễu lấm tấm ở ĐÚNG những chỗ đó. Sửa
    // bằng cách đặt near/far SÁT theo đúng khoảng cách camera-nhân vật đo được mỗi khung (entry.distance),
    // thay vì 1 khoảng cố định quá rộng dùng chung cho mọi tỉ lệ model — độ chính xác depth buffer tập
    // trung đúng vào vùng camera thực sự cần nhìn, hết hẳn z-fighting mà vẫn không phụ thuộc đơn vị world
    // tuyệt đối của từng model.
    camera.near = entry.distance * 0.1;
    camera.far = entry.distance * 10;
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);
    // SỬA (phản hồi thật user, gửi ảnh mẫu lần 2: "Vẫy tay/Nhảy/Vỗ tay/Múa kiếm" VẪN còn nhiễu dù đã sửa
    // near/far — trong khi "Đứng yên/Đi bộ/Chạy/Ngồi" vẫn sạch) — ROOT CAUSE THẬT: ctx.drawImage() lên
    // canvas 2D đích dùng chế độ hoà trộn mặc định "source-over" — nơi nào nguồn (renderer.domElement) có
    // alpha=0 (trong suốt, tức ngoài bóng nhân vật) thì KHÔNG XOÁ pixel cũ đang có sẵn ở canvas đích, chỉ
    // "không vẽ gì thêm" ở đó. Round-robin chỉ cập nhật 1 clip mỗi N khung hình (N = số thumbnail đang
    // hiện) nên mỗi lần ĐẾN LƯỢT, dáng người có thể đã đổi NHIỀU so với lần vẽ trước — các động tác XOAY
    // TAY/CHÂN RỘNG (vẫy tay quơ xa, nhảy co duỗi chân tay, vỗ tay đưa tay ra trước, vung kiếm) để lại
    // "vệt bóng ma" ở những vùng dáng CŨ từng chiếm nhưng dáng MỚI không còn che tới — dồn qua nhiều lần vẽ
    // chồng lên nhau thành đốm nhiễu loang lổ đúng như ảnh user gửi. Động tác ít xê dịch silhouette (đứng
    // yên, đi/chạy bước đều, ngồi) thì vùng che phủ gần như không đổi nên không lộ bug này. Fix: XOÁ SẠCH
    // canvas đích (clearRect) TRƯỚC mỗi lần drawImage, đảm bảo mỗi khung vẽ LUÔN bắt đầu từ nền trong suốt
    // sạch, không còn pixel sót lại từ lần vẽ trước.
    targets.forEach((canvas) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(renderer.domElement, 0, 0, canvas.width, canvas.height);
    });
  }
  requestAnimationFrame(loop);

  managers.set(modelUrl, manager);
  return manager;
}

export function MotionThumbnail({ modelUrl, clipName, className }: { modelUrl: string; clipName: string; className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const manager = getManager(modelUrl);
    let cancelled = false;

    manager.readyPromise.then(() => {
      if (cancelled || !manager.template) return;
      if (!manager.clips.has(clipName)) {
        const clip = manager.animations.find((c) => c.name === clipName);
        const group = cloneSkeleton(manager.template) as THREE.Group;
        manager.scene.add(group);
        // SỬA (phát hiện qua debug: Box3.setFromObject(group) đo ra kích thước gần như BẰNG 0 ngay lúc vừa
        // scene.add() — trong khi geometry.boundingSphere thật của mesh bên trong lại đúng, bình thường
        // (bán kính ~1.1) — group VỪA thêm vào scene chưa có matrixWorld cập nhật (Three.js chỉ tự cập nhật
        // matrixWorld trong renderer.render(), chưa render lần nào thì vẫn còn ma trận CŨ/mặc định từ lúc
        // KHỞI TẠO group — với group gốc tải từ GLTFLoader, matrixWorld mặc định đó có thể mang theo tỉ lệ
        // vô cùng nhỏ nếu bản thân mesh áp dụng matrix cục bộ phức tạp) — gọi updateMatrixWorld(true) NGAY
        // TRƯỚC khi đo Box3 để ép tính lại đúng ma trận thế giới thật của group + toàn bộ xương con.
        group.updateMatrixWorld(true);
        const mixer = new THREE.AnimationMixer(group);
        if (clip) mixer.clipAction(clip).setLoop(THREE.LoopRepeat, Infinity).play();

        const box = new THREE.Box3().setFromObject(group);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        const distance = (maxDim / 2 / Math.tan((manager.camera.fov * Math.PI) / 180 / 2)) * 1.6;

        manager.clips.set(clipName, { group, mixer, lastUpdate: performance.now(), center, distance });
        manager.order.push(clipName);
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = THUMB_RENDER_SIZE;
      canvas.height = THUMB_RENDER_SIZE;
      let set = manager.canvases.get(clipName);
      if (!set) {
        set = new Set();
        manager.canvases.set(clipName, set);
      }
      set.add(canvas);
    });

    return () => {
      cancelled = true;
      const canvas = canvasRef.current;
      const set = manager.canvases.get(clipName);
      if (canvas && set) set.delete(canvas);
    };
  }, [modelUrl, clipName]);

  return <canvas ref={canvasRef} className={className} />;
}
