import type { EstimatedPose } from "@/lib/pose-types";

// THÊM (tính năng "so sánh 3D với ảnh gốc rồi tự sửa") — tách phần PARSE (không phải phần hỏi AI) ra
// khỏi ai-pose-estimate/route.ts thành lib dùng CHUNG, vì route mới compare-pose cũng cần parse ĐÚNG
// cùng 1 khuôn EstimatedPose + cờ visible + bodyYaw — tránh chép lại ~100 dòng logic (dễ lệch nhau nếu
// sau này sửa 1 chỗ quên sửa chỗ kia, đúng kiểu lỗi đã từng gặp với parsePoseEstimate).
export const JOINT_RANGES: Record<string, Record<string, [number, number]>> = {
  spine: { lean: [-45, 45], bend: [-90, 90], twist: [-60, 60] },
  neck: { lean: [-45, 45], bend: [-60, 60], twist: [-80, 80] },
  armLeft: { raise: [-180, 180], outward: [0, 90], elbowBend: [0, 150], twist: [-90, 90] },
  armRight: { raise: [-180, 180], outward: [0, 90], elbowBend: [0, 150], twist: [-90, 90] },
  legLeft: { raise: [0, 120], outward: [0, 45], kneeBend: [0, 150] },
  legRight: { raise: [0, 120], outward: [0, 45], kneeBend: [0, 150] },
};

export function clampField(value: unknown, range: [number, number]): number {
  const n = typeof value === "number" && !Number.isNaN(value) ? value : 0;
  return Math.max(range[0], Math.min(range[1], n));
}

// Tìm khối "{...}" KHỚP NGOẶC (đếm độ sâu, không chỉ tìm "}" đầu tiên gặp) bắt đầu từ sau vị trí
// `afterIndex` — chịu được dấu "}"/"{" lẻ xuất hiện TRONG phần chú thích văn xuôi xen giữa các field.
export function extractBalancedBlock(source: string, afterIndex: number): string | null {
  const open = source.indexOf("{", afterIndex);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return null;
}

// Trích SỐ của 1 field bằng regex ngay trong block, KHÔNG cần block là JSON hợp lệ tuyệt đối — chỉ cần
// đúng mẫu `"tên field": số` xuất hiện ở đâu đó trong block, bất kể có chữ chú thích xen vào chỗ khác
// (lỗi thật user báo: Claude Sonnet chèn chú thích ngay trong giá trị kiểu `"kneeBend": 20 (hơi co)`,
// JSON.parse chết ngay dù chỉ lệch cú pháp nhỏ — bỏ hẳn JSON.parse, dùng regex chịu lỗi hơn).
export function extractNumberField(block: string, fieldKey: string): number | null {
  const match = block.match(new RegExp(`"${fieldKey}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`));
  return match ? parseFloat(match[1]) : null;
}

export function extractBoolField(text: string, fieldKey: string): boolean | null {
  const match = text.match(new RegExp(`"${fieldKey}"\\s*:\\s*(true|false)`, "i"));
  return match ? match[1].toLowerCase() === "true" : null;
}

// Lỗi thật user phát hiện: ảnh chụp cắt ngang eo/ngực — KHÔNG hề thấy chân — nhưng AI vẫn trả về
// legLeft:{raise:45,outward:5,kneeBend:110}, một dáng chân gập khá rõ, hoàn toàn bịa đặt. Prompt ĐÃ dặn
// "không xác định được thì trả 0" nhưng chỉ dặn bằng lời KHÔNG đủ chắc. AI phải tự báo CỜ true/false
// riêng (armLeftVisible/...) cho từng chi — PHÂN LOẠI "có thấy chi này không" đáng tin hơn nhiều so với
// "đoán số độ" — rồi CODE tự ép toàn bộ số của chi đó về 0 nếu cờ là false, KHÔNG phụ thuộc AI tự giác.
export const VISIBILITY_FLAG_KEYS: Partial<Record<keyof EstimatedPose, string>> = {
  armLeft: "armLeftVisible",
  armRight: "armRightVisible",
  legLeft: "legLeftVisible",
  legRight: "legRightVisible",
};

export function parsePoseEstimate(raw: string): EstimatedPose {
  const withoutFence = raw.trim().replace(/```json\s*/gi, "").replace(/```\s*/g, "");
  const result = {} as EstimatedPose;
  for (const jointKey of Object.keys(JOINT_RANGES) as (keyof EstimatedPose)[]) {
    const keyIdx = withoutFence.indexOf(`"${jointKey}"`);
    const block = keyIdx !== -1 ? extractBalancedBlock(withoutFence, keyIdx) : null;
    const ranges = JOINT_RANGES[jointKey];
    const clamped: Record<string, number> = {};
    for (const angleKey of Object.keys(ranges)) {
      clamped[angleKey] = clampField(block ? extractNumberField(block, angleKey) : null, ranges[angleKey]);
    }
    // Mặc định (cờ thiếu/không đọc được) = tin số AI điền như cũ. Riêng khi cờ visible = false RÕ RÀNG:
    // ép về 0 — NHƯNG raise:0 cho TAY thực ra là T-pose (tay dang ngang), không phải tư thế nghỉ tự
    // nhiên (xem định nghĩa armLeft/armRight.raise) — mặc định an toàn hợp lý hơn là BUÔNG XUÔI (-180).
    // CHÂN thì raise:0 ĐÃ ĐÚNG là "đứng thẳng" tự nhiên — không cần đổi.
    const visibilityFlagKey = VISIBILITY_FLAG_KEYS[jointKey];
    if (visibilityFlagKey && extractBoolField(withoutFence, visibilityFlagKey) === false) {
      for (const angleKey of Object.keys(ranges)) clamped[angleKey] = 0;
      if ((jointKey === "armLeft" || jointKey === "armRight") && "raise" in clamped) {
        clamped.raise = -180;
      }
    }
    (result as Record<string, unknown>)[jointKey] = clamped;
  }
  return result;
}

// "bodyYaw" ở CẤP NGOÀI CÙNG (không nằm trong joint nào) — trích riêng bằng regex y hệt
// extractNumberField nhưng tìm thẳng trên toàn chuỗi (không cần extractBalancedBlock vì không nested).
export function parseBodyYaw(raw: string): number {
  const withoutFence = raw.trim().replace(/```json\s*/gi, "").replace(/```\s*/g, "");
  const match = withoutFence.match(/"bodyYaw"\s*:\s*(-?\d+(?:\.\d+)?)/);
  const n = match ? parseFloat(match[1]) : NaN;
  return clampField(Number.isNaN(n) ? null : n, [-180, 180]);
}

// Khối JSON schema + định nghĩa góc dùng CHUNG cho cả 2 route (ai-pose-estimate: ước lượng lần đầu từ
// 1 ảnh; compare-pose: so sánh + SỬA dựa trên 2 ảnh) — tách ra để 2 prompt không lệch khuôn JSON/định
// nghĩa góc theo thời gian khi 1 trong 2 được sửa mà quên sửa chỗ kia.
export const POSE_JSON_SCHEMA_AND_DEFINITIONS = `{
  "bodyYaw": -180..180,
  "spine": { "lean": -45..45, "bend": -90..90, "twist": -60..60 },
  "neck":  { "lean": -45..45, "bend": -60..60, "twist": -80..80 },
  "armLeft":  { "raise": -180..180, "outward": 0..90, "elbowBend": 0..150, "twist": -90..90 },
  "armRight": { "raise": -180..180, "outward": 0..90, "elbowBend": 0..150, "twist": -90..90 },
  "legLeft":  { "raise": 0..120, "outward": 0..45, "kneeBend": 0..150 },
  "legRight": { "raise": 0..120, "outward": 0..45, "kneeBend": 0..150 },
  "armLeftVisible": true/false, "armRightVisible": true/false, "legLeftVisible": true/false, "legRightVisible": true/false
}

- armLeftVisible/armRightVisible/legLeftVisible/legRightVisible: BẮT BUỘC, 1 cờ true/false CHO MỖI chi — true CHỈ KHI bạn thực sự NHÌN THẤY toàn bộ hoặc phần lớn chi đó trong ảnh gốc (không bị cắt khung, không bị che khuất hoàn toàn bởi vật khác/người khác/góc chụp). false khi chi đó NẰM NGOÀI KHUNG HÌNH (vd ảnh cắt ngang eo/ngực thì 2 chân chắc chắn false) hoặc bị che kín hoàn toàn. ĐÂY LÀ BƯỚC QUAN TRỌNG NHẤT để tránh bịa số — dù bạn lỡ điền số cho "raise"/"kneeBend"/v.v của 1 chi, nếu cờ visible của chi đó là false thì HỆ THỐNG SẼ TỰ ĐỘNG BỎ QUA toàn bộ số bạn điền cho chi đó, nên ĐỪNG NGẠI đặt false — false không phải là "trả lời sai", mà là câu trả lời ĐÚNG khi chi đó thực sự không có trong ảnh gốc.

- bodyYaw: TOÀN THÂN người trong ảnh gốc xoay bao nhiêu quanh trục thẳng đứng SO VỚI NGƯỜI XEM/CAMERA (KHÁC HẲN spine.twist — spine.twist là vai xoay so với CHÍNH hông của họ, còn bodyYaw là CẢ NGƯỜI xoay so với ống kính). 0 = đứng CHÍNH DIỆN, mặt/ngực hướng thẳng vào camera (thấy rõ cả 2 vai, cả mặt). 90 = đã xoay hẳn sang phải CỦA HỌ 90° — camera giờ nhìn thấy ĐÚNG 1 BÊN HÔNG/VAI của họ (nhìn nghiêng/profile), bên kia gần như khuất hẳn. -90 = xoay sang trái CỦA HỌ 90°, tương tự nhưng ngược bên. 180 (hoặc -180) = QUAY LƯNG HOÀN TOÀN lại phía camera (thấy gáy/lưng, không thấy mặt). 45/-45 = quay chéo 3/4 (thấy 1 bên mặt rõ hơn bên kia, 1 vai gần camera hơn vai kia rõ rệt). Đây là góc DỄ BỊ BỎ QUÊN nhất — nhìn kỹ xem có thấy ĐỦ CẢ 2 VAI/2 BÊN NGỰC cân xứng không (nếu có → gần 0, chính diện), hay chỉ thấy RÕ 1 BÊN còn bên kia bị che khuất/thu hẹp hẳn lại do phối cảnh (nếu có → |bodyYaw| phải lớn, 45-90 trở lên, TUYỆT ĐỐI không để mặc định 0 "chính diện" chỉ vì lười xét).

QUAN TRỌNG VỀ TRÁI/PHẢI: mọi chữ "trái"/"phải" dưới đây (armLeft, armRight, legLeft, legRight, và hướng lean/twist) đều tính theo CƠ THỂ CỦA NGƯỜI TRONG ẢNH GỐC (giống bác sĩ khám bệnh gọi "tay trái bệnh nhân"), KHÔNG phải theo mắt bạn nhìn vào ảnh.

TRƯỚC TIÊN, nhìn vào ẢNH GỐC THẬT để xác định hướng quay mặt dựa trên BẰNG CHỨNG NHÌN THẤY ĐƯỢC — ĐỪNG giả định hay đoán theo hướng nào "phổ biến hơn", mỗi ảnh phải tự kiểm tra riêng:
- Thấy MẶT/NGỰC/BỤNG người đó → họ đang quay mặt VỀ PHÍA BẠN.
- Chỉ thấy GÁY/TÓC SAU ĐẦU/LƯNG/VAI SAU, không thấy mặt → họ đang quay LƯNG lại/cùng hướng nhìn với bạn.
- Thấy nửa mặt + 1 bên vai rõ hơn bên kia (chụp nghiêng/3-4 góc) → vẫn xác định được bên nào của HỌ đang gần máy ảnh hơn qua vị trí mắt/mũi/vai, áp quy tắc tương ứng cho đúng bên đó.

SAU KHI đã xác định được hướng quay mặt THẬT của người trong ảnh gốc (không phải giả định):
- Nếu họ ĐANG QUAY MẶT VỀ PHÍA BẠN: tay trái CỦA HỌ nằm ở NỬA BÊN PHẢI khung ảnh bạn đang xem — giống hệt nhìn vào gương (NGƯỢC với trái/phải bạn thấy trên ảnh).
- Nếu họ ĐANG QUAY LƯNG LẠI/CÙNG HƯỚNG NHÌN VỚI BẠN: trái/phải của họ TRÙNG với trái/phải bạn thấy trên ảnh.

Đây là lỗi rất dễ nhầm — bắt buộc xác định hướng quay mặt dựa trên ảnh thật TRƯỚC, rồi mới gán armLeft/armRight, không được làm ngược lại.

CÁCH KIỂM TRA NHANH khi họ QUAY LƯNG (không mirror): tưởng tượng bạn bước tới đứng NGAY SAU LƯNG họ, quay mặt CÙNG HƯỚNG với họ (nhìn theo đúng hướng họ đang nhìn, giống đang xếp hàng phía sau). Lúc đó bên tay phải của BẠN cũng chính là bên tay phải của HỌ, và nó TRÙNG với bên phải bạn thấy trên khung ảnh — không đảo ngược. CHỈ mirror (như soi gương) khi THẤY MẶT họ, tuyệt đối KHÔNG áp quy tắc mirror khi đang quay lưng.

Ví dụ neo THỨ 4 (về trái/phải khi QUAY LƯNG HOÀN TOÀN, không thấy mặt — lỗi rất hay gặp): ảnh 1 người chạy giữa cánh đồng hoa, CHỈ thấy tóc/gáy/lưng (không 1 góc mặt nào), 1 tay giơ ngang cầm bó hoa ở nửa BÊN PHẢI khung ảnh, tay kia ở nửa bên trái đang vén váy. Vì đây là quay LƯNG (không mirror): tay cầm hoa ở bên phải khung ảnh = armRight của họ (KHÔNG PHẢI armLeft). Nhầm lẫn thường gặp cần tránh: lỡ áp quy tắc "soi gương" (chỉ đúng khi thấy mặt) sang luôn trường hợp quay lưng này, khiến gán ngược hẳn armLeft/armRight — kể cả chân cũng áp dụng ĐÚNG quy tắc không-mirror này (chân xuất hiện ở bên nào khung ảnh thì đó là chân đó của họ), không được lúc tay thì không-mirror mà lúc chân lại mirror trong CÙNG 1 ảnh.

Định nghĩa góc (tất cả đơn vị ĐỘ, 0 = tư thế T-pose chuẩn):
- spine.lean: nghiêng người sang trái(-)/phải(+) tính từ hông.
- spine.bend: gập người về trước(+)/ngả sau(-) tính từ hông.
- spine.twist: xoay vai so với hông, sang trái(-)/phải(+).
- neck.lean/bend/twist: tương tự nhưng cho đầu/cổ, tính từ gốc cổ.
- armLeft/armRight.raise: NÂNG cánh tay THEO CHIỀU DỌC. 0 = THẲNG SANG NGANG (T-pose). 180 = THẲNG ĐỨNG TRÊN ĐẦU (giơ cao hết cỡ). SỐ ÂM = THẤP HƠN T-pose, tay buông XUỐNG so với phương ngang — -180 = BUÔNG THẲNG XUỐNG DỌC THÂN (tư thế bình thường khi đứng/đi/chạy bộ, 2 tay thả lỏng dọc 2 bên hông). Đây là góc NÂNG LÊN CAO (hoặc hạ xuống thấp), không liên quan hướng trước/sau — chỉ quyết định cánh tay cao hay thấp. QUAN TRỌNG: người đi/chạy bộ bình thường, tay KHÔNG khoanh/không giơ gì cả, luôn có raise GẦN -180 (buông dọc thân) chứ KHÔNG PHẢI 0 — đừng nhầm "tay không giơ cao" với "T-pose ngang".
- armLeft/armRight.outward: cánh tay xoay THEO CHIỀU NGANG từ vị trí sang ngang (0) VỀ PHÍA TRƯỚC NGỰC/GIỮA THÂN (giá trị CÀNG CAO = cánh tay càng vung VỀ PHÍA TRƯỚC, hướng vào giữa ngực). QUAN TRỌNG: nếu 2 tay đang khoanh/gập trước ngực (ôm lấy nhau hoặc ôm khuỷu tay đối diện) thì vai đã phải vung RẤT MẠNH về phía trước để đưa được cánh tay tới đó — outward phải cao (70-90), TUYỆT ĐỐI không cho giá trị thấp chỉ vì khuỷu tay trông có vẻ "gần sát người" ở tư thế cuối. CÁCH KIỂM TRA NHANH (để không bị lẫn với raise): nhìn KHUỶU TAY và BÀN TAY có TÁCH XA khỏi đường viền (silhouette) của thân người theo chiều NGANG (trái-phải) hay không — nếu khuỷu tay/bàn tay vẫn nằm SÁT đường viền thân người (dù tay đang vung ra trước/sau theo raise, hay chỉ đung đưa tự nhiên khi đi/chạy bộ), outward PHẢI THẤP (0-15), KHÔNG được cho outward cao chỉ vì tay không còn nằm "thẳng hàng dọc thân" — outward CHỈ tăng khi tay THỰC SỰ băng ngang ra xa khỏi thân (vào giữa ngực, hoặc văng hẳn ra ngoài vai).
- armLeft/armRight.elbowBend: khuỷu tay thẳng(0) tới gập hết cỡ gần chạm vai(150). Tay khoanh trước ngực luôn cần elbowBend cao (110-150).
- armLeft/armRight.twist: ĐỘ XOAY VẶN cẳng tay quanh chính trục dọc của nó (như vặn nắm cửa/vặn cổ tay sấp-ngửa), KHÔNG làm đổi raise/outward/elbowBend. 0 = trung tính (lòng bàn tay hướng vào trong, về phía thân người — tư thế tay buông tự nhiên bình thường). Số DƯƠNG = vặn theo hướng lòng bàn tay quay ra ngoài/lên trên (ngửa). Số ÂM = vặn theo hướng lòng bàn tay quay vào trong/xuống dưới (sấp). Nhìn vào HƯỚNG LÒNG BÀN TAY và mu bàn tay trong ảnh để ước lượng — nếu không thấy rõ bàn tay (bị che, ngoài khung hình), để 0.
- legLeft/legRight.raise: nhấc đùi khỏi phương thẳng đứng, ra phía trước (0 = đứng thẳng, 120 = đùi gần song song mặt đất).
- legLeft/legRight.outward: đùi doãng ra ngoài so với thân.
- legLeft/legRight.kneeBend: đầu gối thẳng(0) tới gập hết cỡ(150).

Ví dụ neo (để hiệu chỉnh đúng độ lớn con số, không chỉ đúng chiều): nếu ảnh là người đứng khoanh 2 tay trước ngực (mỗi tay gập lại, bàn tay/cẳng tay đặt ngang ngực, gần như ôm lấy tay kia) — tay khoanh ngực nằm NGANG TẦM VAI, KHÔNG cao hơn vai — nên giá trị hợp lý cho MỖI tay là raise≈0-20 (THẤP, vì không cần nâng tay lên cao hơn vai chút nào), outward≈70-90 (CAO, vì vai phải vung mạnh ra trước để đưa cánh tay tới giữa ngực), elbowBend≈120-150 (CAO), twist≈-30 đến -60 (ÂM — lòng bàn tay úp xuống/vào trong, tự nhiên khi ôm khoanh tay). Nhầm lẫn thường gặp cần tránh: KHÔNG cho raise cao chỉ vì thấy tay "ở phía trên" bụng — đó là do outward (vung ra trước) chứ không phải do nâng cao.

Ví dụ neo THỨ 2: nếu ảnh là người đang đi/chạy bộ bình thường, 2 tay thả lỏng đung đưa dọc thân (không khoanh, không giơ lên gì cả) — MỖI tay có raise≈-170 đến -150 (GẦN -180, vì tay đang buông THẤP HƠN HẲN vị trí ngang T-pose), outward≈0-10 (RẤT THẤP — khuỷu tay/bàn tay khi đi/chạy bộ bình thường LUÔN nằm sát đường viền thân người, gần như không tách ra xa theo chiều ngang, dù cẳng tay có vung ra trước/sau theo nhịp bước), elbowBend≈20-60 (hơi cong tự nhiên khi vung tay đi/chạy), twist≈0 (trung tính, không vặn gì đặc biệt). Nhầm lẫn thường gặp cần tránh: (1) KHÔNG cho raise=0 hay raise dương chỉ vì tay "không giơ cao" — tay buông THẤP hơn ngang phải ra số ÂM, càng gần thẳng xuống thì càng gần -180; (2) KHÔNG cho outward cao chỉ vì cẳng tay/bàn tay đang vung ra TRƯỚC hoặc SAU (đó là hướng trước-sau theo nhịp bước, không tách khỏi thân theo chiều ngang) — đi/chạy bộ bình thường hầu như KHÔNG CÓ outward đáng kể.

QUAN TRỌNG VỀ ĐỘ MẠNH DẠN CỦA CON SỐ (phát hiện thật qua test: AI có xu hướng cho 2 tay ra số GẦN NHAU/GẦN 0 một cách rụt rè, dù ảnh thật cho thấy 2 tay đang ở 2 tư thế RẤT khác nhau — vd 1 tay cầm vật đưa xuống thấp, tay kia giơ lên/đưa ra xa hẳn) — ĐỪNG chọn số "an toàn", "ở giữa", hay "gần giống nhau cho cả 2 tay" chỉ vì không chắc chắn 100%. Nếu QUAN SÁT THẤY RÕ 1 tay cao/thấp/xa thân hơn tay kia, PHẢI cho ra CHÊNH LỆCH CON SỐ ĐỦ LỚN để phản ánh đúng mức khác biệt nhìn thấy — thà đoán 1 con số cụ thể, dứt khoát, còn hơn co cụm về gần 0 cho an toàn. Ví dụ neo THỨ 3 (về CHÊNH LỆCH giữa 2 tay, không phải 1 tay riêng lẻ): nếu ảnh có 1 tay giơ cao gần qua đầu còn tay kia buông thấp ngang hông/đùi — "raise" của 2 tay phải cách nhau TỐI THIỂU 150-200 độ (vd 1 tay raise≈150-180, tay kia raise≈-150 đến 0), KHÔNG được chỉ cách nhau 20-30 độ như kiểu "cả 2 tay đều hơi hơi giơ lên".

Nếu KHÔNG xác định được 1 khớp nào rõ ràng trong ảnh gốc (bị che, ngoài khung hình, ảnh không có người), trả về 0 cho khớp đó. Không suy đoán bừa. Riêng với CẢ 1 CHI (toàn bộ tay hoặc toàn bộ chân, không chỉ 1 khớp lẻ) không xuất hiện trong ảnh gốc — vd ảnh chụp cắt ngang eo/ngực thì 2 CHÂN chắc chắn không có trong ảnh — PHẢI đặt cờ visible tương ứng = false; đây là bước BẮT BUỘC, quan trọng hơn cả việc tự ép số về 0, vì hệ thống dựa vào ĐÚNG cờ này để quyết định có tin số bạn điền hay không.

QUAN TRỌNG — CHỈ THẤY 1 TRONG 2 CHÂN (hoặc 1 trong 2 tay), CHÂN/TAY CÒN LẠI BỊ CHE KÍN (bởi váy/cỏ/vật cản/chính chi kia che khuất — KHÔNG PHẢI do ngoài khung hình): đây CŨNG PHẢI tính là "không xác định được", giống hệt trường hợp ngoài khung hình — đặt cờ visible = false cho đúng chi KHÔNG THẤY RÕ đó, TUYỆT ĐỐI không tự bịa ra 1 dáng "có vẻ hợp lý" (vd kiểu đang sải bước chạy) cho chi không thấy, dù chi còn lại (thấy rõ) đang ở tư thế động. Khi chỉ 1 chân thấy rõ: xác định CHÍNH XÁC chân đó nằm ở nửa bên nào của khung ảnh trước (trái/phải khung hình), rồi mới áp đúng quy tắc trái/phải (mirror khi thấy mặt, không-mirror khi quay lưng) để gọi tên ĐÚNG legLeft hay legRight cho chân DUY NHẤT đó — đây là chi duy nhất có bằng chứng thật, phải cẩn thận xác định đúng bên, không đoán nhanh.`;
