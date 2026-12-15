// Why a model call failed, in a few kinds: logged with the turn, and turned
// into a message the participant can act on (the provider's own message is
// technical, and the AI SDK hides it as "An error occurred." by default).

export type ErrorKind =
    | 'no_credit'
    | 'auth'
    | 'rate_limit'
    | 'overloaded'
    | 'timeout'
    | 'network'
    | 'other';

interface ErrorLike {
    message?: unknown;
    statusCode?: unknown;
    responseBody?: unknown;
    lastError?: unknown;
    cause?: unknown;
    name?: unknown;
    code?: unknown;
}

// The innermost error: retries wrap the last attempt's error.
function innermost(err: unknown): ErrorLike {
    let current = (err ?? {}) as ErrorLike;
    for (let i = 0; i < 5; i++) {
        const next = current.lastError ?? undefined;
        if (!next || typeof next !== 'object') break;
        current = next as ErrorLike;
    }
    return current;
}

export function errorKind(err: unknown): ErrorKind {
    const e = innermost(err);
    const status = typeof e.statusCode === 'number' ? e.statusCode : 0;
    const text = `${String(e.message ?? '')} ${String(
        e.responseBody ?? ''
    )}`.toLowerCase();
    if (text.includes('credit balance')) return 'no_credit';
    if (status === 401 || status === 403 || text.includes('x-api-key')) {
        return 'auth';
    }
    if (status === 429) return 'rate_limit';
    if (status === 529 || status === 503 || text.includes('overloaded')) {
        return 'overloaded';
    }
    if (
        e.name === 'TimeoutError' ||
        e.name === 'AbortError' ||
        text.includes('timed out') ||
        text.includes('timeout')
    ) {
        return 'timeout';
    }
    const code = String(e.code ?? (e.cause as ErrorLike)?.code ?? '');
    if (
        ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN'].includes(
            code
        ) ||
        text.includes('fetch failed')
    ) {
        return 'network';
    }
    return 'other';
}

const MESSAGES: Record<ErrorKind, string> = {
    no_credit:
        "The assistant can't reply right now: its API account has no credit left. Please tell the researcher.",
    auth:
        "The assistant can't reply right now: its API key isn't accepted. Please tell the researcher.",
    rate_limit:
        'The assistant is receiving too many requests. Please wait a moment and try again.',
    overloaded:
        'The assistant is busy right now. Please wait a moment and try again.',
    timeout: 'The assistant took too long to reply. Please try again.',
    network:
        "The assistant couldn't reach its service. Please try again in a moment.",
    other: "Something went wrong with the assistant's reply. Please try again.",
};

/** The message shown in the chat for a failed reply. */
export function errorMessage(err: unknown): string {
    return MESSAGES[errorKind(err)];
}
