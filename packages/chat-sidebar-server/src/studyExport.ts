// A participant's sessions from the research log (guidanceLog.ts), for
// analysis after each session: a readable timeline per block with a summary,
// and the same events as CSV and JSONL. Pure, so it can be tested.

import { logToCsv } from './logCsv.js';

type Json = Record<string, any>;

export interface LogLine {
    at: string;
    event: string;
    session_id?: string;
    participant?: string;
    condition?: string;
    block?: string;
    thread_id?: string;
    payload?: Json;
    [key: string]: unknown;
}

const CONDITION_LABELS: Record<string, string> = {
    dashboard: 'Dashboard only',
    chat: 'Chat only',
    prototype: 'Sidebar prototype',
};

const PAGE_UPDATE_PREFIX = 'On the page, I ';
const REPLY_PREVIEW = 600;

export function parseLog(jsonl: string): LogLine[] {
    const lines: LogLine[] = [];
    for (const line of jsonl.split('\n')) {
        if (!line.trim()) continue;
        try {
            const entry = JSON.parse(line);
            if (entry && typeof entry.at === 'string') lines.push(entry);
        } catch {
            /* a malformed line is skipped */
        }
    }
    return lines;
}

/** The participant's lines (all their sessions, or one), oldest first. */
export function selectLines(
    lines: LogLine[],
    participant: string,
    session?: string
): LogLine[] {
    return lines
        .filter(
            l =>
                l.participant === participant &&
                (!session || l.session_id === session)
        )
        .sort((a, b) => a.at.localeCompare(b.at));
}

export function linesToJsonl(lines: LogLine[]): string {
    return lines.map(l => JSON.stringify(l)).join('\n') + '\n';
}

export function linesToCsv(lines: LogLine[]): string {
    return logToCsv(linesToJsonl(lines));
}

function oneLine(text: unknown, max = 300): string {
    const s = String(text ?? '')
        .replace(/\s+/g, ' ')
        .trim();
    return s.length > max ? `${s.slice(0, max)}…` : s;
}

function clock(at: string): string {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? at : d.toTimeString().slice(0, 8);
}

function elapsed(from: string, to: string): string {
    const ms = Math.max(0, Date.parse(to) - Date.parse(from));
    const s = Math.round(ms / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function seconds(ms: unknown): string {
    return typeof ms === 'number' ? `${(ms / 1000).toFixed(1)} s` : '?';
}

/** One timeline line for an event, or null for events not worth a line. */
export function describeLine(line: LogLine): string | null {
    const p = line.payload ?? {};
    switch (line.event) {
        case 'block_start':
            return `**Block started** (${CONDITION_LABELS[
                line.condition ?? ''
            ] ?? line.condition}${p.topic ? `, topic: ${p.topic}` : ''})`;
        case 'block_end':
            return '**Block ended**';
        case 'condition_change':
            return `**Condition changed** to ${CONDITION_LABELS[
                String(p.new_value)
            ] ?? p.new_value}`;
        case 'task_answer':
            return `**Participant's answer**: final question: "${oneLine(
                p.final_question,
                1000
            )}"; findings: "${oneLine(p.findings, 2000)}"`;
        case 'page_view':
            return `[page] ${p.page_type ?? 'page'}${
                p.summary ? `: ${oneLine(p.summary, 400)}` : ''
            }`;
        case 'ui_click':
            return `[click] ${oneLine(p.label, 120)}${
                p.page_type ? ` (on ${p.page_type})` : ''
            }`;
        case 'badge_hover':
            return `[badge] hovered badge ${p.key ?? ''} on the page`;
        case 'badge_click':
            return `[badge] followed ${p.question ??
                'a badge'} from the chat to ${oneLine(p.target, 120)}${
                p.elsewhere ? ' (on another page)' : ''
            }`;
        case 'badge_plan': {
            const marks = Array.isArray(p.marks) ? p.marks.length : undefined;
            return `[badges] placed${
                marks !== undefined ? ` ${marks}` : ''
            } marks`;
        }
        case 'chat_turn': {
            const parts: string[] = [];
            const user = p.user_message;
            if (typeof user === 'string' && user) {
                parts.push(
                    user.startsWith(PAGE_UPDATE_PREFIX)
                        ? `[chat] Sidebar sent the page step: "${oneLine(
                              user,
                              300
                          )}"`
                        : `[chat] **Participant**: "${oneLine(user, 1500)}"`
                );
            }
            if (p.error) {
                parts.push(`[chat] Reply failed: ${oneLine(p.error, 300)}`);
                return parts.join('\n  - ');
            }
            const tools = Array.isArray(p.tool_calls)
                ? p.tool_calls.map((t: Json) => t.tool)
                : [];
            const tokens = p.usage
                ? `${p.usage.inputTokens ?? '?'} in / ${p.usage.outputTokens ??
                      '?'} out tokens`
                : '';
            const meta = [
                seconds(p.latency_ms),
                tools.length ? `tools: ${tools.join(', ')}` : '',
                tokens,
            ]
                .filter(Boolean)
                .join('; ');
            parts.push(
                `[chat] Assistant (${meta}): ${oneLine(
                    p.reply,
                    REPLY_PREVIEW
                ) || '(no text)'}`
            );
            return parts.join('\n  - ');
        }
        case 'classification': {
            const c = p.classification ?? {};
            const bits = [
                c.request_type,
                c.goal && `goal ${c.goal}`,
                c.level,
                Array.isArray(c.gaps) && c.gaps.length
                    ? `gaps ${c.gaps.join(', ')}`
                    : '',
            ].filter(Boolean);
            return `[question] classified as ${bits.join(' · ')}${
                c.drafts?.working_question
                    ? `; working question: "${oneLine(
                          c.drafts.working_question,
                          300
                      )}"`
                    : ''
            }`;
        }
        case 'classification_error':
            return `[question] classification failed`;
        case 'slot_edit':
        case 'option_pick':
            return `[box] set ${p.slot ?? 'a part'}: ${
                p.old_value ? `"${oneLine(p.old_value, 100)}" → ` : ''
            }"${oneLine(p.new_value, 100)}"`;
        case 'aim_edit':
        case 'question_edit':
            return `[box] edited the ${
                line.event === 'aim_edit' ? 'broad aim' : 'working question'
            }: "${oneLine(p.new_value, 300)}"`;
        case 'send_question':
            return `[box] sent the working question to the chat`;
        case 'restore':
            return `[history] went back to an earlier question: "${oneLine(
                p.question,
                200
            )}"`;
        case 'topic_change':
            return `[history] new topic: ${oneLine(p.topic_title, 200)}`;
        case 'portal_navigation':
            return `[portal] the sidebar moved the portal to ${oneLine(
                p.href ?? p.target,
                200
            )}`;
        case 'part_select':
            return `[box] selected question part ${oneLine(p.part, 100)}`;
        case 'report_generated':
            return `[report] generated the research report (${
                String(p.report ?? '').length
            } characters)`;
        // Shown through the chat turn they cause, or bookkeeping only.
        case 'page_update_sent':
        case 'slot_answer_sent':
        case 'page_action':
        case 'badge_mismatch':
            return null;
        default:
            return `[${line.event}] ${oneLine(JSON.stringify(p), 200)}`;
    }
}

interface BlockSummary {
    session: string;
    block: string;
    condition: string;
    topic: string;
    start: string;
    end: string;
    typed: number;
    pageSteps: number;
    replies: number;
    meanReplyMs: number | null;
    tokensIn: number;
    tokensOut: number;
    pageViews: number;
    distinctPages: number;
    clicks: number;
    boxEdits: number;
    badgeUses: number;
    levels: Record<string, number>;
    answer?: Json;
}

function summarize(session: string, lines: LogLine[]): BlockSummary {
    const start = lines.find(l => l.event === 'block_start');
    const end = [...lines].reverse().find(l => l.event === 'block_end');
    const turns = lines.filter(l => l.event === 'chat_turn');
    const replies = turns.filter(t => !t.payload?.error);
    const latencies = replies
        .map(t => t.payload?.latency_ms)
        .filter((x): x is number => typeof x === 'number');
    const levels: Record<string, number> = {};
    for (const l of lines) {
        if (l.event !== 'classification') continue;
        const c = l.payload?.classification ?? {};
        const key = c.level ?? c.request_type ?? 'unknown';
        levels[key] = (levels[key] ?? 0) + 1;
    }
    const views = lines.filter(l => l.event === 'page_view');
    const lastAnswer = [...lines]
        .reverse()
        .find(l => l.event === 'task_answer');
    const userText = (t: LogLine) =>
        typeof t.payload?.user_message === 'string'
            ? (t.payload.user_message as string)
            : '';
    return {
        session,
        block: (start ?? lines[0]).block ?? '',
        condition:
            (start ?? lines.find(l => l.condition) ?? lines[0]).condition ?? '',
        topic: String(start?.payload?.topic ?? ''),
        start: (start ?? lines[0]).at,
        end: (end ?? lines[lines.length - 1]).at,
        typed: turns.filter(
            t => userText(t) && !userText(t).startsWith(PAGE_UPDATE_PREFIX)
        ).length,
        pageSteps: turns.filter(t => userText(t).startsWith(PAGE_UPDATE_PREFIX))
            .length,
        replies: replies.length,
        meanReplyMs: latencies.length
            ? latencies.reduce((a, b) => a + b, 0) / latencies.length
            : null,
        tokensIn: turns.reduce(
            (sum, t) => sum + (t.payload?.usage?.inputTokens ?? 0),
            0
        ),
        tokensOut: turns.reduce(
            (sum, t) => sum + (t.payload?.usage?.outputTokens ?? 0),
            0
        ),
        pageViews: views.length,
        distinctPages: new Set(views.map(v => v.payload?.page_type)).size,
        clicks: lines.filter(l => l.event === 'ui_click').length,
        boxEdits: lines.filter(l =>
            ['slot_edit', 'option_pick', 'aim_edit', 'question_edit'].includes(
                l.event
            )
        ).length,
        badgeUses: lines.filter(l =>
            ['badge_click', 'badge_hover'].includes(l.event)
        ).length,
        levels,
        answer: lastAnswer?.payload,
    };
}

/** Groups lines by study session (one per block), in order of start. */
export function groupBySession(lines: LogLine[]): Map<string, LogLine[]> {
    const groups = new Map<string, LogLine[]>();
    for (const line of lines) {
        const key = line.session_id || '(no session)';
        const group = groups.get(key) ?? [];
        group.push(line);
        groups.set(key, group);
    }
    return groups;
}

/** The participant's timeline as Markdown: per block a summary, then events. */
export function timelineMarkdown(
    participant: string,
    lines: LogLine[]
): string {
    const out: string[] = [`# Session log: participant ${participant}`, ''];
    if (lines.length === 0) {
        out.push('No events logged for this participant.');
        return out.join('\n') + '\n';
    }
    out.push(
        `Exported ${new Date().toISOString()}. Times are the server's local time; "+m:ss" is time since the block started.`,
        ''
    );
    for (const [session, group] of groupBySession(lines)) {
        const s = summarize(session, group);
        out.push(
            `## Block ${s.block || '?'}: ${CONDITION_LABELS[s.condition] ??
                (s.condition || 'no condition')}${
                s.topic ? ` (${s.topic})` : ''
            }`,
            '',
            `| Measure | Value |`,
            `|---|---|`,
            `| Session id | ${session} |`,
            `| Start → end | ${clock(s.start)} → ${clock(s.end)} (${elapsed(
                s.start,
                s.end
            )}) |`,
            `| Messages typed by the participant | ${s.typed} |`,
            `| Page steps sent to the chat | ${s.pageSteps} |`,
            `| Assistant replies (mean time) | ${s.replies}${
                s.meanReplyMs !== null ? ` (${seconds(s.meanReplyMs)})` : ''
            } |`,
            `| Tokens (in / out) | ${s.tokensIn} / ${s.tokensOut} |`,
            `| Page views (distinct page types) | ${s.pageViews} (${s.distinctPages}) |`,
            `| Clicks on the portal | ${s.clicks} |`,
            `| Research question box edits | ${s.boxEdits} |`,
            `| Badge hovers and clicks | ${s.badgeUses} |`,
            `| Question levels | ${Object.entries(s.levels)
                .map(([k, v]) => `${k}: ${v}`)
                .join(', ') || '–'} |`,
            ''
        );
        if (s.answer) {
            out.push(
                `**Final question:** ${oneLine(s.answer.final_question, 2000) ||
                    '–'}`,
                '',
                `**Findings:** ${oneLine(s.answer.findings, 4000) || '–'}`,
                ''
            );
        }
        out.push('### Timeline', '');
        for (const line of group) {
            const text = describeLine(line);
            if (!text) continue;
            out.push(
                `- ${clock(line.at)} (+${elapsed(s.start, line.at)}) ${text}`
            );
        }
        out.push('');
    }
    return out.join('\n');
}
