export function apiUrl(path: string): string {
  return path.startsWith('/') ? path : `/${path}`;
}

function isHtmlPayload(contentType: string, rawText: string): boolean {
  if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
    return true;
  }
  const trimmed = rawText.trimStart().toLowerCase();
  return trimmed.startsWith('<!doctype') || trimmed.startsWith('<html');
}

function buildHtmlResponseError(status: number): Error {
  return new Error(
    `Máy chủ trả về trang HTML thay vì JSON từ API (HTTP ${status}). ` +
      'Vui lòng kiểm tra backend Express đang hoạt động và xử lý đúng các đường dẫn /api/*.',
  );
}

export async function parseJsonResponse<T>(response: Response, fallbackError: string): Promise<T> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const rawText = await response.text();

  if (isHtmlPayload(contentType, rawText)) {
    throw buildHtmlResponseError(response.status);
  }

  let parsed: (T & { error?: string }) | null = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText) as T & { error?: string };
    } catch {
      throw new Error(
        `${fallbackError} Phản hồi từ máy chủ không phải JSON hợp lệ (HTTP ${response.status}).`,
      );
    }
  }

  if (!response.ok) {
    throw new Error(parsed?.error || `${fallbackError} (HTTP ${response.status}).`);
  }

  if (parsed === null) {
    throw new Error(`${fallbackError} Máy chủ trả về phản hồi rỗng (HTTP ${response.status}).`);
  }

  return parsed;
}

export async function ensureSseResponse(response: Response, fallbackError: string): Promise<void> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  if (!response.ok) {
    const rawText = await response.text();
    if (isHtmlPayload(contentType, rawText)) {
      throw buildHtmlResponseError(response.status);
    }
    try {
      const parsed = JSON.parse(rawText) as { error?: string };
      throw new Error(parsed.error || `${fallbackError} (HTTP ${response.status}).`);
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new Error(`${fallbackError} (HTTP ${response.status}).`);
      }
      throw err;
    }
  }

  if (!contentType.includes('text/event-stream')) {
    const rawText = await response.text().catch(() => '');
    if (isHtmlPayload(contentType, rawText)) {
      throw buildHtmlResponseError(response.status);
    }
    throw new Error(
      `${fallbackError} Định dạng phản hồi không phải luồng sự kiện AI (Content-Type: ${contentType || 'không xác định'}).`,
    );
  }
}
