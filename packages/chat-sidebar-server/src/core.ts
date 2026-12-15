// All configured providers are live; getModel() picks one per request.

import {
    streamText,
    generateText,
    convertToModelMessages,
    createUIMessageStream,
    pipeUIMessageStreamToResponse,
    Output,
    stepCountIs,
    tool,
    CallSettings,
    LanguageModel,
    ToolSet,
    UIMessage,
} from 'ai';
import { ServerResponse } from 'http';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { z } from 'zod';
import { anthropic } from '@ai-sdk/anthropic';
import { createVertexAnthropic } from '@ai-sdk/google-vertex/anthropic';
import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { createMCPClient, MCPClient } from '@ai-sdk/mcp';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { LangfuseClient } from '@langfuse/client';
import {
    formatCandidates,
    HighlightAnnotation,
    HighlightCandidate,
    MAX_ANNOTATIONS,
    narrowCandidates,
    TARGET_TYPES,
    validateAnnotations,
} from './highlights.js';
import {
    Classification,
    findLatestClassification,
    formatClassifierInput,
    GuidanceContext,
    RawClassificationSchema,
    resolveClassification,
    textOfMessage,
} from './classification.js';
import { guidanceBlock, parseSections } from './guidance.js';
import { dataTools } from './data/tools.js';
import { logGuidanceEvent } from './guidanceLog.js';
import { ErrorKind, errorKind, errorMessage } from './errors.js';

const vertexAnthropic = createVertexAnthropic({
    project: process.env.GOOGLE_VERTEX_PROJECT,
    location: process.env.GOOGLE_VERTEX_LOCATION || 'global',
});

const bedrock = createAmazonBedrock({
    region: process.env.AWS_REGION,
    credentialProvider: defaultProvider(),
});

const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID;

// Follow-up suggestions always run on this small Bedrock model, whatever the
// user picked for the chat itself.
const SUGGESTIONS_MODEL_ID =
    process.env.SUGGESTIONS_MODEL_ID ||
    'us.anthropic.claude-haiku-4-5-20251001-v1:0';

// Direct Anthropic and Vertex access currently use Sonnet 5.
const CLAUDE_MODEL_ID = 'claude-sonnet-5';

// The SDK's provider-agnostic reasoning setting, so one value maps to each
// provider's own knob (Anthropic `thinking`, Bedrock `reasoningConfig`) —
// a provider-keyed `providerOptions` would silently no-op on the others.
type ReasoningEffort = NonNullable<CallSettings['reasoning']>;

const REASONING_EFFORT_VALUES: readonly ReasoningEffort[] = [
    'provider-default',
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
];

function getReasoningEffort(): ReasoningEffort {
    const configured = process.env.REASONING_EFFORT;
    if (!configured) return 'medium';
    if (!REASONING_EFFORT_VALUES.includes(configured as ReasoningEffort)) {
        throw new Error(
            `Invalid REASONING_EFFORT "${configured}" — expected one of: ${REASONING_EFFORT_VALUES.join(
                ', '
            )}.`
        );
    }
    return configured as ReasoningEffort;
}

const REASONING_EFFORT = getReasoningEffort();

// Fallback for the Langfuse prompt fetch, if it's unreachable.
const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCAL_SYSTEM_PROMPT_TEXT = readFileSync(
    join(__dirname, 'systemPrompt.md'),
    'utf-8'
);
// Added to the system prompt in the chat-only study condition, which has no
// guidance block to say how to answer the user's steps on the page.
const CHAT_ONLY_PROMPT_TEXT = readFileSync(
    join(__dirname, 'chatOnlyPrompt.md'),
    'utf-8'
);
const LOCAL_REPORT_PROMPT_TEXT = readFileSync(
    join(__dirname, 'reportPrompt.md'),
    'utf-8'
);
const LOCAL_FOLLOWUPS_PROMPT_TEXT = readFileSync(
    join(__dirname, 'followupsPrompt.md'),
    'utf-8'
);
const LOCAL_HIGHLIGHTS_PROMPT_TEXT = readFileSync(
    join(__dirname, 'highlightsPrompt.md'),
    'utf-8'
);
// Codebook version 6: the request classification and the per-level guidance
// added to the reply's system prompt. Local only, not in Langfuse.
const CLASSIFY_PROMPT_TEXT = readFileSync(
    join(__dirname, 'classifyPrompt.md'),
    'utf-8'
);
const GUIDANCE_SECTIONS = parseSections(
    readFileSync(join(__dirname, 'guidancePrompt.md'), 'utf-8')
);
// What the assistant can and can't do, so the follow-ups suggest only what it
// can deliver.
const CAPABILITIES_PROMPT_TEXT = readFileSync(
    join(__dirname, 'capabilitiesPrompt.md'),
    'utf-8'
);

// Accept LANGFUSE_HOST too — this deployment's shell env uses the older name.
const langfuse =
    process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
        ? new LangfuseClient({
              baseUrl:
                  process.env.LANGFUSE_BASE_URL || process.env.LANGFUSE_HOST,
          })
        : undefined;

async function getSystemPrompt(pageHref?: string): Promise<string> {
    const systemPrompt = langfuse
        ? (
              await langfuse.prompt.get('cBioChat Sidebar System Prompt', {
                  label: 'latest',
                  fallback: LOCAL_SYSTEM_PROMPT_TEXT,
              })
          ).prompt
        : LOCAL_SYSTEM_PROMPT_TEXT;
    return pageHref
        ? `${systemPrompt}\n\nThe user is currently viewing this cBioPortal page: ${pageHref}`
        : systemPrompt;
}

// Not wired to Langfuse yet — the plan is one sidebar prompt in Langfuse
// distinguished by tag (e.g. "report" vs. the main chat prompt above), not a
// separate prompt name. Switch to that once the tag scheme exists:
// const reportPrompt = langfuse
//     ? (await langfuse.prompt.get('cBioChat Sidebar Prompt', {
//           label: 'latest',
//           tag: 'report',
//           fallback: LOCAL_REPORT_PROMPT_TEXT,
//       })).prompt
//     : LOCAL_REPORT_PROMPT_TEXT;
async function getReportPrompt(): Promise<string> {
    return LOCAL_REPORT_PROMPT_TEXT;
}

// Optional and independent — unset means that server's tools aren't offered
// (same pattern as AVAILABLE_MODELS below).
interface McpServerConfig {
    name: string;
    url: string;
}
const MCP_SERVERS: McpServerConfig[] = [
    process.env.NAVIGATOR_MCP_URL && {
        name: 'navigator',
        url: process.env.NAVIGATOR_MCP_URL,
    },
    process.env.CBIOPORTAL_MCP_URL && {
        name: 'cbioportal-mcp',
        url: process.env.CBIOPORTAL_MCP_URL,
    },
].filter((s): s is McpServerConfig => Boolean(s));

function describeError(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

function withTimeout<T>(
    promise: Promise<T>,
    ms: number,
    label: string
): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${ms}ms`)),
            ms
        );
        promise.then(
            v => {
                clearTimeout(timer);
                resolve(v);
            },
            err => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

// Bounds a handshake that connects but never completes.
const MCP_CONNECT_TIMEOUT_MS = 10_000;

const mcpClientPromises = new Map<string, Promise<MCPClient>>();
function getMcpClient(server: McpServerConfig): Promise<MCPClient> {
    let promise = mcpClientPromises.get(server.name);
    if (!promise) {
        promise = withTimeout(
            createMCPClient({ transport: { type: 'http', url: server.url } }),
            MCP_CONNECT_TIMEOUT_MS,
            `${server.name} MCP connect`
        );
        // Evict on failure so later calls retry instead of awaiting the same rejection.
        promise.catch(() => {
            if (mcpClientPromises.get(server.name) === promise) {
                mcpClientPromises.delete(server.name);
            }
        });
        mcpClientPromises.set(server.name, promise);
    }
    return promise;
}

// Tool lists rarely change — avoid a round trip per message.
const MCP_TOOLS_CACHE_MS = 5 * 60 * 1000;
const mcpToolsCache = new Map<string, { tools: ToolSet; fetchedAt: number }>();

async function fetchToolsFrom(server: McpServerConfig): Promise<ToolSet> {
    const cached = mcpToolsCache.get(server.name);
    if (cached && Date.now() - cached.fetchedAt < MCP_TOOLS_CACHE_MS) {
        return cached.tools;
    }
    let client: MCPClient | undefined;
    try {
        client = await getMcpClient(server);
        const tools = await client.tools();
        mcpToolsCache.set(server.name, { tools, fetchedAt: Date.now() });
        return tools;
    } catch (err) {
        console.error(`${server.name} MCP unavailable:`, describeError(err));
        mcpClientPromises.delete(server.name);
        // Connect succeeded but tools() failed — close the orphaned client.
        client?.close().catch(() => {});
        // Degrade to the last known-good tools rather than dropping them.
        return cached?.tools ?? {};
    }
}

// A server being unreachable shouldn't fail the whole chat.
async function getMcpTools(): Promise<ToolSet> {
    const toolSets = await Promise.all(MCP_SERVERS.map(fetchToolsFrom));
    const merged: ToolSet = {};
    MCP_SERVERS.forEach((server, i) => {
        for (const [name, tool] of Object.entries(toolSets[i])) {
            if (name in merged) {
                console.error(
                    `MCP tool name collision on "${name}" from ${server.name} — keeping the first one registered`
                );
                continue;
            }
            merged[name] = tool;
        }
    });
    return merged;
}

// No `execute` — client-side tool; the browser navigates and reports back
// via addToolOutput.
const goToPageTool = tool({
    description: `Immediately navigates the user's browser to a cBioPortal URL — the user is taken there right away, with no confirmation step. Once the navigate_to_* tools have produced URL(s), call this yourself, without waiting to be asked, with the main one: the page that most directly answers the user's request. Call it at most once per reply. Still include that URL and any others as markdown links in your reply, so the user can open them manually if navigation fails. In guided chats the output also lists the elements of the new page that set_highlights can mark. Don't call it when the user is already on that page or is asking about the page they're on. Resolve the correct URL first (e.g. via resolve_and_route / navigate_to_* tools) if you don't already have it.`,
    inputSchema: z.object({
        url: z
            .string()
            .describe(
                'A cBioPortal path, e.g. "/study?id=brca_tcga_pan_can_atlas_2018" or "/results/oncoprint?...".'
            ),
    }),
});

// Also client-side — only the browser has the live page store.
const getPageDetailsTool = tool({
    description:
        "Returns a snapshot of what the user's current cBioPortal page is actually showing right now — e.g. the size and makeup of their currently filtered cohort — reflecting their on-screen filters exactly, not a re-derivation of them. Takes no input. May return { available: false } if the current page type isn't supported yet.",
    inputSchema: z.object({}),
});

// Also client-side — the research question lives in the sidebar, per chat.
const setResearchQuestionTool = tool({
    description:
        "Sets the research question shown at the top of the sidebar for this chat. The sidebar uses it to mark the most relevant studies, charts and tabs on the user's page with numbered badges. Call it when the user asks to set or change their research question, or states a clear, lasting research goal they want the page to be guided by. Don't call it for one-off questions.",
    inputSchema: z.object({
        question: z
            .string()
            .describe(
                'The research question, as one concise sentence in the user\'s words, e.g. "Does TP53 mutation status affect survival in breast cancer?"'
            ),
    }),
});

// Also client-side, and offered only in guided turns: the sidebar checks the
// marks against the page, numbers the results and draws the badges, then
// returns the accepted marks for the reply's text to refer to.
const setHighlightsTool = tool({
    description:
        "Marks elements of the user's cBioPortal page with badges that the text of your answer refers to. Call it before writing the answer's text (after go_to_page, when you navigate); if it rejects a mark you need, call it once more with the full corrected list, which replaces the earlier one. Result marks are numbered 1, 2, 3… in the order you give them. The output lists the accepted marks and their tokens ([[1]], [[context]], [[next]]); start each matching sentence of your answer with its token.",
    inputSchema: z.object({
        marks: z
            .array(
                z.object({
                    cue: z
                        .enum(['context', 'result', 'next_step'])
                        .describe(
                            "context: the cohort the user is looking at; result: where the answer is (numbered, reading order); next_step: where to do the one next step that follows from this answer's finding (to test, explain or extend it)"
                        ),
                    target: z
                        .string()
                        .describe(
                            'An element copied exactly from the elements list as "<targetType>:<targetId>"; "context" for the context mark'
                        ),
                    tooltip: z
                        .string()
                        .describe(
                            "At most 10 words saying what to look at or do here, not the element's title"
                        ),
                    part: z
                        .string()
                        .optional()
                        .describe(
                            'Multi-part answers only: the part this mark belongs to, or "shared" when it serves every part'
                        ),
                })
            )
            .max(7),
    }),
});

// Ids are "<provider>:<model>".
function getModel(id: string): LanguageModel {
    const separatorIndex = id.indexOf(':');
    const provider = id.slice(0, separatorIndex);
    const modelId = id.slice(separatorIndex + 1);
    switch (provider) {
        case 'anthropic':
            return anthropic(modelId);
        case 'vertex':
            return vertexAnthropic(modelId);
        case 'bedrock':
            if (!BEDROCK_MODEL_ID || modelId !== BEDROCK_MODEL_ID) {
                throw new Error(`Unknown Bedrock model id: "${modelId}"`);
            }
            return bedrock(BEDROCK_MODEL_ID);
        default:
            throw new Error(`Unknown model id: "${id}"`);
    }
}

export interface ModelInfo {
    id: string;
    name: string;
}

// Only listed if its credentials are configured.
export const AVAILABLE_MODELS: readonly ModelInfo[] = [
    process.env.ANTHROPIC_API_KEY && {
        id: `anthropic:${CLAUDE_MODEL_ID}`,
        name: 'Claude Sonnet 5 (Anthropic)',
    },
    process.env.GOOGLE_VERTEX_PROJECT && {
        id: `vertex:${CLAUDE_MODEL_ID}`,
        name: 'Claude Sonnet 5 (Vertex)',
    },
    BEDROCK_MODEL_ID && {
        id: `bedrock:${BEDROCK_MODEL_ID}`,
        name: `${BEDROCK_MODEL_ID} (Amazon Bedrock)`,
    },
].filter((m): m is ModelInfo => Boolean(m));

export const MODEL = AVAILABLE_MODELS[0]?.id ?? '(none configured)';

// Who sent a chat request in a user study, for the log.
export interface StudyRequest {
    sessionId: string;
    participant: string;
    condition: string;
    block: string;
    threadId: string;
}

// The system prompt without its research question section, for the chat-only
// condition, which has no research question.
function withoutResearchQuestion(system: string): string {
    return system.replace(/## Research Question\n[\s\S]*?(?=\n---|\n## )/, '');
}

const MAX_LOGGED_TEXT = 12_000;
const MAX_LOGGED_INPUT = 600;

function textOfLastUser(uiMessages: UIMessage[]): string | null {
    const last = uiMessages.at(-1);
    return last?.role === 'user' ? textOfMessage(last) : null;
}

export interface GuidanceRequest {
    context: GuidanceContext;
    sessionId: string;
    participant: string;
    threadId: string;
}

// Classification runs on the chat model unless overridden, as
// "<provider>:<model>" like the model picker's ids.
const CLASSIFIER_MODEL_ID = process.env.CLASSIFIER_MODEL_ID;
// The reply waits for the classification; past this it goes ahead unguided
// and the sidebar offers to classify the message again.
const CLASSIFY_TIMEOUT_MS = 45_000;

export async function runClassification(
    message: string,
    context: GuidanceContext,
    chatModelId: string,
    pageHref: string | undefined,
    abortSignal?: AbortSignal
): Promise<{
    classification: Classification;
    modelId: string;
    latencyMs: number;
}> {
    const modelId = CLASSIFIER_MODEL_ID || chatModelId;
    const started = Date.now();
    const signals = [AbortSignal.timeout(CLASSIFY_TIMEOUT_MS)];
    if (abortSignal) signals.push(abortSignal);
    const { output } = await generateText({
        model: getModel(modelId),
        // The codebook prompt is the same on every call: cached, so only the
        // per-message part is read anew.
        instructions: {
            role: 'system',
            content: CLASSIFY_PROMPT_TEXT,
            providerOptions: {
                anthropic: { cacheControl: { type: 'ephemeral' } },
                bedrock: { cachePoint: { type: 'default' } },
            },
        },
        messages: [
            {
                role: 'user',
                content: formatClassifierInput(message, context, pageHref),
            },
        ],
        output: Output.object({ schema: RawClassificationSchema }),
        // Filling in the codebook's fields needs no extended thinking, and
        // it roughly halves the output the reply waits for.
        reasoning: 'none',
        abortSignal: AbortSignal.any(signals),
    });
    return {
        classification: resolveClassification(output, context, message),
        modelId,
        latencyMs: Date.now() - started,
    };
}

export async function runChat(
    uiMessages: UIMessage[],
    res: ServerResponse,
    model?: string,
    pageHref?: string,
    guidance?: GuidanceRequest,
    study?: StudyRequest
): Promise<void> {
    const modelId = model || AVAILABLE_MODELS[0]?.id;
    if (!modelId) {
        throw new Error('No model available — see AVAILABLE_MODELS.');
    }
    const chatOnly = study?.condition === 'chat';
    const [basePrompt, mcpTools] = await Promise.all([
        getSystemPrompt(pageHref),
        getMcpTools(),
    ]);
    const system = chatOnly
        ? `${withoutResearchQuestion(basePrompt)}\n\n${CHAT_ONLY_PROMPT_TEXT}`
        : basePrompt;
    const tools: ToolSet = {
        ...mcpTools,
        ...dataTools,
        go_to_page: goToPageTool,
        get_page_details: getPageDetailsTool,
        ...(chatOnly ? {} : { set_research_question: setResearchQuestionTool }),
    };
    const messages = await convertToModelMessages(uiMessages);
    const startedAt = Date.now();
    // One log line per request: the user's message (none for a continuation
    // after a client-side tool call), the reply, its tool calls, tokens and
    // time.
    const logTurn = (payload: Record<string, unknown>) => {
        if (!study) return;
        void logGuidanceEvent({
            event: 'chat_turn',
            session_id: study.sessionId,
            participant: study.participant,
            condition: study.condition,
            block: study.block,
            thread_id: study.threadId,
            payload: {
                user_message: textOfLastUser(uiMessages),
                continuation: uiMessages.at(-1)?.role !== 'user',
                model: modelId,
                page_href: pageHref ?? null,
                latency_ms: Date.now() - startedAt,
                ...payload,
            },
        });
    };
    const streamReply = (replySystem: string, replyTools: ToolSet = tools) =>
        streamText({
            onEnd: event => {
                logTurn({
                    reply: event.steps
                        .map(step => step.text)
                        .filter(Boolean)
                        .join('\n\n')
                        .slice(0, MAX_LOGGED_TEXT),
                    tool_calls: event.steps.flatMap(step =>
                        step.toolCalls.map(call => ({
                            tool: call.toolName,
                            input: JSON.stringify(call.input ?? null).slice(
                                0,
                                MAX_LOGGED_INPUT
                            ),
                        }))
                    ),
                    tool_errors: event.steps.flatMap(step =>
                        step.content
                            .filter(part => part.type === 'tool-error')
                            .map(part =>
                                part.type === 'tool-error'
                                    ? `${part.toolName}: ${describeError(
                                          part.error
                                      )}`
                                    : ''
                            )
                    ),
                    steps: event.steps.length,
                    finish_reason: event.finishReason,
                    usage: event.totalUsage,
                });
            },
            onError: ({ error }) => {
                logTurn({
                    error: describeError(error),
                    error_kind: errorKind(error),
                });
            },
            model: getModel(modelId),
            system: replySystem,
            tools: replyTools,
            reasoning: REASONING_EFFORT,
            // The generic setting leaves Bedrock's `display` unset, where the
            // other providers ask for summarized thinking; without it the
            // sidebar's reasoning disclosure would stay empty on Bedrock.
            // Merges with, rather than replaces, the reasoningConfig the
            // generic setting produces.
            providerOptions: {
                bedrock: { reasoningConfig: { display: 'summarized' } },
            },
            stopWhen: stepCountIs(30),
            messages,
        });

    if (!guidance) {
        await streamReply(system).pipeUIMessageStreamToResponse(res, {
            onError: errorMessage,
        });
        return;
    }

    const stream = createUIMessageStream({
        execute: async ({ writer }) => {
            const classification = await classifyTurn(
                uiMessages,
                guidance,
                modelId,
                pageHref,
                study
            );
            if (classification.fresh) {
                writer.write({
                    type: 'data-classification',
                    data: classification.value,
                });
            } else if (classification.failedMessage) {
                writer.write({
                    type: 'data-classification-error',
                    data: { message: classification.failedMessage },
                });
            }
            const replySystem = classification.value
                ? `${system}\n\n${guidanceBlock(
                      GUIDANCE_SECTIONS,
                      classification.value,
                      guidance.context
                  )}`
                : system;
            // Marks need the turn's classification (it lists what can be
            // marked); without one the reply goes ahead without them.
            const replyTools = classification.value
                ? { ...tools, set_highlights: setHighlightsTool }
                : tools;
            writer.merge(
                streamReply(replySystem, replyTools).toUIMessageStream({
                    onError: errorMessage,
                })
            );
        },
        onError: errorMessage,
    });
    await pipeUIMessageStreamToResponse({ response: res, stream });
}

/**
 * Classifies one message outside a chat turn: the sidebar's retry after a
 * classification failed. Logged like a turn's classification.
 */
export async function runStandaloneClassification(
    message: string,
    guidance: GuidanceRequest,
    model: string | undefined,
    pageHref: string | undefined,
    abortSignal: AbortSignal
): Promise<Classification> {
    const modelId = model || AVAILABLE_MODELS[0]?.id;
    if (!modelId) {
        throw new Error('No model available — see AVAILABLE_MODELS.');
    }
    const base = {
        session_id: guidance.sessionId,
        participant: guidance.participant,
        thread_id: guidance.threadId,
    };
    try {
        const {
            classification,
            modelId: usedModel,
            latencyMs,
        } = await runClassification(
            message,
            guidance.context,
            modelId,
            pageHref,
            abortSignal
        );
        void logGuidanceEvent({
            ...base,
            event: 'classification',
            payload: {
                classification,
                model: usedModel,
                latency_ms: latencyMs,
                page_href: pageHref ?? null,
                retry: true,
            },
        });
        return classification;
    } catch (err) {
        void logGuidanceEvent({
            ...base,
            event: 'classification_error',
            payload: { message, error: describeError(err), retry: true },
        });
        throw err;
    }
}

// A new user message is classified; a continuation after a client-side tool
// call (the last message is the assistant's) reuses the turn's classification.
// A failed classification is logged and the reply goes ahead unguided.
async function classifyTurn(
    uiMessages: UIMessage[],
    guidance: GuidanceRequest,
    modelId: string,
    pageHref: string | undefined,
    study?: StudyRequest
): Promise<{
    value: Classification | undefined;
    fresh: boolean;
    // The message whose classification failed, so the sidebar can retry it.
    failedMessage?: string;
}> {
    const last = uiMessages.at(-1);
    const previous = findLatestClassification(uiMessages);
    if (last?.role !== 'user') return { value: previous, fresh: false };
    const message = textOfMessage(last).slice(0, 4000);
    if (!message) return { value: undefined, fresh: false };
    const history = uiMessages
        .slice(0, -1)
        .filter(m => m.role === 'user')
        .map(textOfMessage)
        .filter(Boolean);
    const context: GuidanceContext = {
        ...guidance.context,
        previous,
        history: guidance.context.history.length
            ? guidance.context.history
            : history.slice(-6).map(h => h.slice(0, 600)),
    };
    const base = {
        session_id: guidance.sessionId,
        participant: guidance.participant,
        thread_id: guidance.threadId,
        condition: study?.condition,
        block: study?.block,
    };
    try {
        const {
            classification,
            modelId: usedModel,
            latencyMs,
        } = await runClassification(message, context, modelId, pageHref);
        void logGuidanceEvent({
            ...base,
            event: 'classification',
            payload: {
                classification,
                model: usedModel,
                latency_ms: latencyMs,
                page_href: pageHref ?? null,
            },
        });
        return { value: classification, fresh: true };
    } catch (err) {
        console.error('classification failed:', describeError(err));
        void logGuidanceEvent({
            ...base,
            event: 'classification_error',
            payload: { message, error: describeError(err) },
        });
        return { value: undefined, fresh: false, failedMessage: message };
    }
}

// No tools — everything the report needs (query results, page-state
// snapshots, navigation URLs) is already in the given history.
export async function runReport(
    uiMessages: UIMessage[],
    model?: string
): Promise<string> {
    const modelId = model || AVAILABLE_MODELS[0]?.id;
    if (!modelId) {
        throw new Error('No model available — see AVAILABLE_MODELS.');
    }
    const system = await getReportPrompt();
    // Claude rejects a request whose messages end on 'assistant' (treats it
    // as an unsupported prefill) — the session's history ends there whenever
    // the last turn was a reply, so append an explicit trigger turn.
    // Reasoning is left out: the report runs without thinking and needs only
    // what was said and what the tools returned. Replaying it would have to
    // be exact — Claude rejects a latest assistant turn whose thinking blocks
    // differ from the original response, and the Bedrock provider drops
    // reasoning parts that carry no signature.
    const messages = await convertToModelMessages(
        uiMessages
            .map(message => ({
                ...message,
                parts: message.parts.filter(part => part.type !== 'reasoning'),
            }))
            .filter(message => message.parts.length > 0)
    );
    const { text } = await generateText({
        model: getModel(modelId),
        system,
        messages: [
            ...messages,
            {
                role: 'user',
                content: 'Compile the research report for this session now.',
            },
        ],
    });
    return text;
}

export interface ModelReadiness {
    ok: boolean;
    model: string;
    kind?: ErrorKind;
    message?: string;
    checkedAt: string;
}

let readiness: { at: number; value: ModelReadiness } | undefined;
const READINESS_TTL_MS = 2 * 60_000;

/**
 * Whether the default model answers: a one-token request, so a missing key or
 * credit shows up before a study block rather than in front of a participant.
 * Cached for two minutes; a failed request costs nothing.
 */
export async function checkModelReady(fresh = false): Promise<ModelReadiness> {
    if (!fresh && readiness && Date.now() - readiness.at < READINESS_TTL_MS) {
        return readiness.value;
    }
    const modelId = AVAILABLE_MODELS[0]?.id;
    let value: ModelReadiness;
    if (!modelId) {
        value = {
            ok: false,
            model: MODEL,
            kind: 'auth',
            message: 'No model is configured: add an API key to .env.',
            checkedAt: new Date().toISOString(),
        };
    } else {
        try {
            await generateText({
                model: getModel(modelId),
                messages: [{ role: 'user', content: 'Reply with OK.' }],
                maxOutputTokens: 1,
                maxRetries: 0,
                abortSignal: AbortSignal.timeout(20_000),
            });
            value = {
                ok: true,
                model: modelId,
                checkedAt: new Date().toISOString(),
            };
        } catch (err) {
            value = {
                ok: false,
                model: modelId,
                kind: errorKind(err),
                message: errorMessage(err),
                checkedAt: new Date().toISOString(),
            };
        }
    }
    readiness = { at: Date.now(), value };
    return value;
}

// Titles come from the opening question alone — enough for a few words, and it
// keeps the call small. No tools, no history, no reasoning.
const TITLE_PROMPT = `Write a title for a cBioPortal research chat that opens with the message below.
Rules: at most six words, no quotes, no trailing punctuation, no filler like "chat about". Reply with the title only.`;

const MAX_TITLE_CHARS = 60;

export async function runTitle(text: string, model?: string): Promise<string> {
    const modelId = model || AVAILABLE_MODELS[0]?.id;
    if (!modelId) {
        throw new Error('No model available — see AVAILABLE_MODELS.');
    }
    const { text: title } = await generateText({
        model: getModel(modelId),
        system: TITLE_PROMPT,
        messages: [{ role: 'user', content: text }],
    });
    return title.trim().slice(0, MAX_TITLE_CHARS);
}

const SuggestionSchema = z.object({ title: z.string(), prompt: z.string() });

export type Suggestion = z.infer<typeof SuggestionSchema>;

// The page the user is on, appended to the follow-ups system prompt.
function formatPageSection(href: string, details: unknown): string {
    return `## Current page\n\nURL: ${href}\n\nDetails (JSON):\n${JSON.stringify(
        details,
        null,
        2
    )}`;
}

const FOLLOWUP_COUNT = 3;

export interface FollowupsInput {
    question: string;
    answer: string;
    href: string;
    details: unknown;
}

// Follow-ups for the latest exchange on the page the user is on, yielded one
// at a time as each is complete. No tools, no reasoning, and only the
// exchange the client sends, so the call stays fast and cheap.
export async function* runFollowups(
    { question, answer, href, details }: FollowupsInput,
    abortSignal: AbortSignal
): AsyncGenerator<Suggestion> {
    const system = `${LOCAL_FOLLOWUPS_PROMPT_TEXT}\n\n${CAPABILITIES_PROMPT_TEXT}\n\n${formatPageSection(
        href,
        details
    )}`;
    // streamText reports failures here rather than throwing.
    let error: unknown;
    const result = streamText({
        model: bedrock(SUGGESTIONS_MODEL_ID),
        system,
        messages: [
            {
                role: 'user',
                content: `## Latest exchange\n\nUser:\n${question}\n\nAssistant:\n${answer}\n\nSuggest follow-ups.`,
            },
        ],
        output: Output.array({ element: SuggestionSchema }),
        abortSignal,
        onError: event => {
            error = event.error;
        },
    });
    let count = 0;
    for await (const suggestion of result.elementStream) {
        yield suggestion;
        if (++count === FOLLOWUP_COUNT) return;
    }
    if (error !== undefined) throw error;
}

const HighlightsSchema = z.object({
    insight: z.string(),
    annotations: z
        .array(
            z.object({
                targetType: z.enum(TARGET_TYPES),
                targetId: z.string(),
                reason: z.string(),
            })
        )
        .max(MAX_ANNOTATIONS),
});

export interface HighlightsInput {
    question: string;
    href: string;
    pageType: string;
    candidates: HighlightCandidate[];
}

export interface HighlightsResult {
    insight: string;
    annotations: HighlightAnnotation[];
}

// The elements of the user's page most relevant to their research question,
// chosen only from the candidates the page offered. No tools, no reasoning.
export async function runHighlights(
    { question, href, pageType, candidates }: HighlightsInput,
    model: string | undefined,
    abortSignal: AbortSignal
): Promise<HighlightsResult> {
    const modelId = model || AVAILABLE_MODELS[0]?.id;
    if (!modelId) {
        throw new Error('No model available — see AVAILABLE_MODELS.');
    }
    if (candidates.length === 0) {
        return { insight: '', annotations: [] };
    }
    const offered = narrowCandidates(question, candidates);
    const { output } = await generateText({
        model: getModel(modelId),
        system: LOCAL_HIGHLIGHTS_PROMPT_TEXT,
        messages: [
            {
                role: 'user',
                content: `## Research question\n\n${question}\n\n## Page\n\nType: ${pageType}\nURL: ${href}\n\n## Candidates (${
                    offered.length
                } of ${candidates.length})\n\n${formatCandidates(offered)}`,
            },
        ],
        output: Output.object({ schema: HighlightsSchema }),
        abortSignal,
    });
    return {
        insight: output.insight.trim(),
        annotations: validateAnnotations(output.annotations, offered),
    };
}
