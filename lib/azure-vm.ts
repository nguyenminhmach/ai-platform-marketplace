import { ClientSecretCredential } from "@azure/identity";

// Client Azure Resource Manager cho VM xử lý mocap (xem kế hoạch Phase 2) — gọi THẲNG REST API bằng
// fetch (không dùng SDK @azure/arm-compute + LRO poller), vì route chạy trên Vercel serverless không
// thể block 10-20 phút chờ 1 lệnh hoàn tất — mỗi hàm ở đây chỉ làm 1 request/response rồi trả về ngay,
// cron-tick (app/api/mocap/cron-tick/route.ts) tự gọi lại ở lượt sau để kiểm tra tiến độ.
const API_VERSION = "2024-11-01";
const MANAGEMENT_SCOPE = "https://management.azure.com/.default";

let cachedCredential: ClientSecretCredential | null = null;
let cachedToken: { value: string; expiresOnMs: number } | null = null;

function getCredential(): ClientSecretCredential {
  if (cachedCredential) return cachedCredential;
  const tenantId = process.env.AZURE_TENANT_ID;
  const clientId = process.env.AZURE_CLIENT_ID;
  const clientSecret = process.env.AZURE_CLIENT_SECRET;
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error("Chưa cấu hình AZURE_TENANT_ID / AZURE_CLIENT_ID / AZURE_CLIENT_SECRET");
  }
  cachedCredential = new ClientSecretCredential(tenantId, clientId, clientSecret);
  return cachedCredential;
}

async function getToken(): Promise<string> {
  // Cache token, chỉ xin lại khi gần hết hạn (trừ hao 2 phút) — tránh xin token mới mỗi lần gọi.
  if (cachedToken && cachedToken.expiresOnMs - Date.now() > 120_000) return cachedToken.value;
  const token = await getCredential().getToken(MANAGEMENT_SCOPE);
  if (!token) throw new Error("Không lấy được access token từ Azure");
  cachedToken = { value: token.token, expiresOnMs: token.expiresOnTimestamp };
  return token.token;
}

function vmBaseUrl(): string {
  const subscriptionId = process.env.AZURE_SUBSCRIPTION_ID;
  const resourceGroup = process.env.AZURE_RESOURCE_GROUP;
  const vmName = process.env.AZURE_VM_NAME;
  if (!subscriptionId || !resourceGroup || !vmName) {
    throw new Error("Chưa cấu hình AZURE_SUBSCRIPTION_ID / AZURE_RESOURCE_GROUP / AZURE_VM_NAME");
  }
  return `https://management.azure.com/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Compute/virtualMachines/${vmName}`;
}

async function armFetch(url: string, init?: RequestInit): Promise<Response> {
  const token = await getToken();
  return fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
}

export type VmPowerState = "running" | "deallocated" | "deallocating" | "starting" | "stopped" | "unknown";

export async function getPowerState(): Promise<VmPowerState> {
  const res = await armFetch(`${vmBaseUrl()}/instanceView?api-version=${API_VERSION}`);
  if (!res.ok) throw new Error(`Azure instanceView lỗi ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { statuses?: { code?: string }[] };
  const code = data.statuses?.find((s) => s.code?.startsWith("PowerState/"))?.code;
  switch (code) {
    case "PowerState/running":
      return "running";
    case "PowerState/deallocated":
      return "deallocated";
    case "PowerState/deallocating":
      return "deallocating";
    case "PowerState/starting":
      return "starting";
    case "PowerState/stopped":
      return "stopped";
    default:
      return "unknown";
  }
}

export async function startVm(): Promise<void> {
  const res = await armFetch(`${vmBaseUrl()}/start?api-version=${API_VERSION}`, { method: "POST" });
  if (!res.ok && res.status !== 202) throw new Error(`Azure start lỗi ${res.status}: ${await res.text()}`);
}

export async function deallocateVm(): Promise<void> {
  const res = await armFetch(`${vmBaseUrl()}/deallocate?api-version=${API_VERSION}`, { method: "POST" });
  if (!res.ok && res.status !== 202) throw new Error(`Azure deallocate lỗi ${res.status}: ${await res.text()}`);
}

export async function dispatchRunCommand(
  runCommandName: string,
  script: string,
  timeoutInSeconds: number
): Promise<void> {
  const body = {
    location: "eastus",
    properties: {
      // SỬA (phát hiện lúc test thật, job #4): Azure trả lỗi 400 thật "source.commandId cannot be used
      // together with source.script" — commandId chỉ dùng cho lệnh dựng sẵn, không đi kèm script tự viết
      // được. "scriptShell" cũng không phải field hợp lệ của resource này (có thể bị âm thầm bỏ qua ở lần
      // thử trước, không phải nguyên nhân thật của lỗi job #2/#3). Chỉ để "script" — Windows VM tự chạy
      // bằng PowerShell mặc định khi không chỉ định commandId (khớp hành vi legacy RunCommand).
      source: { script },
      asyncExecution: true,
      timeoutInSeconds,
      treatFailureAsDeploymentFailure: false,
    },
  };
  const res = await armFetch(`${vmBaseUrl()}/runCommands/${runCommandName}?api-version=${API_VERSION}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Azure dispatchRunCommand lỗi ${res.status}: ${await res.text()}`);
}

export type RunCommandResult =
  | { state: "not_found" }
  | { state: "pending_or_running" }
  | { state: "succeeded"; output: string; exitCode: number | null }
  | { state: "failed"; output: string; error: string; exitCode: number | null };

export async function getRunCommandStatus(runCommandName: string): Promise<RunCommandResult> {
  const res = await armFetch(
    `${vmBaseUrl()}/runCommands/${runCommandName}?$expand=instanceView&api-version=${API_VERSION}`
  );
  if (res.status === 404) return { state: "not_found" };
  if (!res.ok) throw new Error(`Azure getRunCommandStatus lỗi ${res.status}: ${await res.text()}`);

  const data = (await res.json()) as {
    properties?: {
      instanceView?: {
        executionState?: string;
        exitCode?: number;
        output?: string;
        error?: string;
      };
    };
  };
  const iv = data.properties?.instanceView;
  const executionState = iv?.executionState ?? "Unknown";
  const output = iv?.output ?? "";
  const exitCode = typeof iv?.exitCode === "number" ? iv.exitCode : null;

  if (executionState === "Pending" || executionState === "Running" || executionState === "Unknown") {
    return { state: "pending_or_running" };
  }
  if (executionState === "Succeeded" && (exitCode === 0 || exitCode === null)) {
    return { state: "succeeded", output, exitCode };
  }
  return { state: "failed", output, error: iv?.error ?? `executionState=${executionState}`, exitCode };
}

export async function deleteRunCommand(runCommandName: string): Promise<void> {
  // Best-effort dọn dẹp — lỗi ở đây không được làm hỏng luồng chính (job đã xử lý xong rồi).
  try {
    await armFetch(`${vmBaseUrl()}/runCommands/${runCommandName}?api-version=${API_VERSION}`, {
      method: "DELETE",
    });
  } catch {
    // bỏ qua
  }
}
