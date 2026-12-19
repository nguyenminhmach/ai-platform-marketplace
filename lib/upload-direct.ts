import { supabaseBrowser } from "@/lib/supabase-browser";

// SỬA (phản hồi thật user: "khi tải ảnh lên ảnh đó dung lượng cao sẽ lâu, em giảm dung lượng xuống" —
// rồi "tab hình ảnh nhanh hơn, không thể nói mạng được vì không phải 1 lần" — đúng, kiểm tra lại thì tab
// "hình ảnh" (VideoTuYTuongClient.tsx, compressImageFile) đã có sẵn 1 chiến lược nén NHIỀU LƯỢT được tinh
// chỉnh kỹ từ phản hồi thật trước đó, trong khi bản đầu của hàm này chỉ nén 1 LƯỢT DUY NHẤT và BỎ QUA hẳn
// việc nén lại nếu ảnh đã nhỏ về KÍCH THƯỚC (dù dung lượng byte vẫn có thể rất nặng, ví dụ PNG chụp màn
// hình ít màu nhưng nén kém) — kém hiệu quả hơn hẳn, đúng là KHÁC THẬT chứ không phải ngẫu nhiên do mạng.
// Giờ áp dụng ĐÚNG cùng chiến lược đã được chứng minh hiệu quả đó: maxDimension 1800 + hạ dần chất lượng
// qua nhiều lượt tới khi dưới ngưỡng mục tiêu (dùng blob.size THẬT, chính xác hơn ước lượng độ dài base64
// của bản kia) hoặc hết lượt thử.
export async function resizeImageFile(file: File, maxDim = 1800, targetBytes = 1.5 * 1024 * 1024): Promise<File> {
  // GIF động: canvas chỉ lấy được 1 khung hình tĩnh, sẽ mất hoạt ảnh — giữ nguyên gốc, không nén.
  if (file.type === "image/gif") return file;

  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const { width, height } = bitmap;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const targetW = Math.round(width * scale);
  const targetH = Math.round(height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return file;
  }
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  bitmap.close();

  const qualitySteps = [0.85, 0.75, 0.6];
  let best: Blob | null = null;
  for (const q of qualitySteps) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", q));
    if (!blob) continue;
    best = blob;
    if (blob.size <= targetBytes) break;
  }
  if (!best) return file;
  const newName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
  return new File([best], newName, { type: "image/jpeg" });
}

// SỬA (bug thật đo được bằng curl -v): đường truyền từ máy khách tới IP Vercel bị nghẽn nặng khi gửi
// body lớn — route trống chỉ làm `await req.text()` cũng treo y như route upload thật, loại hẳn khả
// năng do code/app logic/Supabase. Ảnh base64 ~800KB từng mất 30s+ không xong dù route tới IP khác
// (httpbin.org) nhận cùng dung lượng trong ~5s. Fix: không gửi bytes ảnh qua Vercel nữa — xin 1 "signed
// upload URL" từ route nhỏ (vài trăm byte, luôn nhanh), rồi trình duyệt tải thẳng lên Supabase Storage
// bằng URL đó, bỏ qua hẳn chặng nghẽn.
function dataUrlToBlob(dataUrl: string): { blob: Blob; mimeType: string; ext: string } {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) throw new Error("Ảnh không hợp lệ");
  const [, mimeType, base64Data] = match;
  const ext = mimeType.split("/")[1] || "jpg";
  const binary = atob(base64Data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { blob: new Blob([bytes], { type: mimeType }), mimeType, ext };
}

export async function uploadImageDirect(dataUrl: string, requestUrlEndpoint: string, bucket: string): Promise<string> {
  const { blob, mimeType, ext } = dataUrlToBlob(dataUrl);
  if (blob.size > 3 * 1024 * 1024) throw new Error("Ảnh tối đa 3MB");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let res: Response;
  try {
    res = await fetch(requestUrlEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ext }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error("Không xin được link tải ảnh (quá 15 giây) — thử lại");
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Không xin được link tải ảnh");
  const { token, path, publicUrl } = data as { token: string; path: string; publicUrl: string };

  const { error: uploadError } = await supabaseBrowser.storage.from(bucket).uploadToSignedUrl(path, token, blob, { contentType: mimeType });
  if (uploadError) throw new Error(uploadError.message || "Tải ảnh lên Supabase thất bại");

  return publicUrl;
}

// SỬA (admin cần tải file .glb lên — xem app/admin/character-models/page.tsx) — bản tổng quát của
// uploadImageDirect ở trên, nhận thẳng 1 File nhị phân (từ <input type="file">) thay vì data URL base64
// (vốn chỉ hợp cho ảnh xuất ra từ canvas/<img>, với file nhị phân có sẵn thì chuyển qua base64 rồi
// chuyển ngược lại là vòng vo không cần thiết, còn phình dung lượng ~33%). Vẫn giữ nguyên chiến lược xin
// "signed upload URL" rồi tải thẳng lên Supabase Storage, né đúng chặng nghẽn Vercel body lớn đã đo
// được (xem ghi chú ở uploadImageDirect).
export async function uploadFileDirect(
  file: File,
  requestUrlEndpoint: string,
  bucket: string,
  opts: { maxBytes: number; allowedExt: string[] }
): Promise<string> {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!opts.allowedExt.includes(ext)) {
    throw new Error(`Chỉ chấp nhận file: ${opts.allowedExt.join(", ")}`);
  }
  if (file.size > opts.maxBytes) {
    throw new Error(`File tối đa ${Math.round(opts.maxBytes / (1024 * 1024))}MB`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let res: Response;
  try {
    res = await fetch(requestUrlEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ext }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error("Không xin được link tải file (quá 15 giây) — thử lại");
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Không xin được link tải file");
  const { token, path, publicUrl } = data as { token: string; path: string; publicUrl: string };

  const { error: uploadError } = await supabaseBrowser.storage
    .from(bucket)
    .uploadToSignedUrl(path, token, file, { contentType: file.type || "application/octet-stream" });
  if (uploadError) throw new Error(uploadError.message || "Tải file lên Supabase thất bại");

  return publicUrl;
}
