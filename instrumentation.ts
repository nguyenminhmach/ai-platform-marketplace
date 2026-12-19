// THÊM (phản hồi thật user: "tìm cách cho đính kèm nhanh hơn" — đo thật bằng console.time trong route
// upload xác nhận: auth chỉ 21ms, nhưng createSignedUploadUrl (1 lệnh gọi HTTPS đơn giản tới Supabase)
// mất tới 3461ms — quá bất thường cho 1 request nhỏ. Khớp đúng kiểu lỗi Node.js + Windows kinh điển: khi
// phân giải DNS, Node ưu tiên thử địa chỉ IPv6 trước, nếu máy/mạng không có IPv6 thật (phổ biến ở VN) thì
// phải đợi timeout kết nối IPv6 thất bại rồi mới rơi về IPv4 — gây đúng độ trễ 1-4 giây thất thường y hệt
// đã thấy rải rác trong log suốt phiên làm việc (kể cả các lỗi "fetch failed" không liên quan route này).
// Fix tại gốc Node.js (không phải lỗi code logic của app): ép DNS luôn trả IPv4 trước, bỏ qua bước thử
// IPv6 vô ích — áp dụng cho MỌI request ra ngoài của toàn server (Supabase, Fal.ai, OpenRouter...), không
// chỉ riêng route upload này.
// SỬA (lỗi thật khi chạy: "Failed to load external module node:dns: Native module not found" — Next.js
// nạp instrumentation.ts vào CẢ 2 môi trường Edge lẫn Node.js để kiểm tra, "import" tĩnh ở đầu file bị
// Edge bundler cố gắng phân giải ngay cả khi code bên trong có điều kiện check runtime — Edge không có
// "node:dns" nên vỡ ngay lúc nạp module, trước khi kịp chạy dòng check if) — đổi sang import ĐỘNG bên
// trong hàm, chỉ thực thi (và chỉ cần tồn tại) khi runtime thật sự là nodejs.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const dns = await import("node:dns");
    dns.setDefaultResultOrder("ipv4first");
  }
}
