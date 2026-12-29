interface Provider {
  baseUrl: string;
  apiKey: string;
  model: string;
}

function providerFromEnv(prefix: "LLM" | "FALLBACK_LLM", optional: boolean): Provider | undefined {
  const baseUrl = process.env[`${prefix}_BASE_URL`]?.trim();
  const apiKey = process.env[`${prefix}_API_KEY`]?.trim();
  const model = process.env[`${prefix}_MODEL`]?.trim();
  const configured = [baseUrl, apiKey, model].filter(Boolean).length;

  if (!configured && optional) return undefined;
  if (!baseUrl || !apiKey || !model) {
    throw new Error(`${prefix} configuration requires BASE_URL, API_KEY, and MODEL`);
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    apiKey,
    model,
  };
}

async function send(provider: Provider, payload: object, timeoutMs: number): Promise<Response> {
  return fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({ ...payload, model: provider.model }),
  });
}

function shouldFailOver(status: number): boolean {
  return status === 429 || (status >= 500 && status < 600);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function chatCompletion(payload: object, timeoutMs = 60_000): Promise<Response> {
  const primary = providerFromEnv("LLM", false);
  const fallback = providerFromEnv("FALLBACK_LLM", true);
  if (!primary) throw new Error("Primary LLM configuration is missing");

  let primaryResponse: Response | undefined;
  let primaryRequestError: string | undefined;
  try {
    primaryResponse = await send(primary, payload, timeoutMs);
  } catch (error) {
    primaryRequestError = errorText(error);
  }

  if (primaryResponse?.ok) return primaryResponse;
  const primaryFailure = primaryResponse
    ? `Primary LLM HTTP ${primaryResponse.status}`
    : `Primary LLM request failed: ${primaryRequestError}`;
  if (primaryResponse && !shouldFailOver(primaryResponse.status)) {
    throw new Error(primaryFailure);
  }
  if (!fallback) {
    throw new Error(`${primaryFailure}; fallback LLM is not configured`);
  }

  try {
    const response = await send(fallback, payload, timeoutMs);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  } catch (error) {
    throw new Error(`${primaryFailure}; fallback LLM request failed: ${errorText(error)}`);
  }
}
