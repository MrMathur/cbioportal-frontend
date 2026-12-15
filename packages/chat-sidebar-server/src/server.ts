import './env.js'; // must be first — see env.ts
import express from 'express';
import cors from 'cors';
import { fileURLToPath } from 'url';
import {
    MODEL,
    AVAILABLE_MODELS,
    runChat,
    runFollowups,
    runHighlights,
    runReport,
    runStandaloneClassification,
    runTitle,
    checkModelReady,
    StudyRequest,
} from './core.js';
import {
    listBlockReports,
    reportPath,
    safeName,
    writeBlockReport,
} from './blockReport.js';
import { parseCandidates } from './highlights.js';
import { parseGuidanceContext } from './classification.js';
import { readFile } from 'fs/promises';
import {
    GUIDANCE_LOG_PATH,
    logGuidanceEvent,
    parseClientEvent,
} from './guidanceLog.js';
import {
    linesToCsv,
    linesToJsonl,
    parseLog,
    selectLines,
    timelineMarkdown,
} from './studyExport.js';

// The study fields a chat request carries (the sidebar's guidanceLog.ts).
function parseStudyRequest(body: unknown): StudyRequest | undefined {
    if (!body || typeof body !== 'object') return undefined;
    const b = body as Record<string, unknown>;
    const str = (x: unknown) => (typeof x === 'string' ? x.slice(0, 100) : '');
    return {
        sessionId: str(b.sessionId),
        participant: str(b.participant),
        condition: str(b.condition),
        block: str(b.block),
        threadId: str(b.threadId),
    };
}

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '127.0.0.1';
const SIDEBAR_DIST = fileURLToPath(new URL('../public', import.meta.url));

// Deployed, the portal backend proxies this service, so requests are same-origin
// and CORS never applies. It only matters for local dev against the Vite server.
const corsOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

const app = express();
app.use(cors(corsOrigins.length ? { origin: corsOrigins } : {}));
app.use(express.json({ limit: '8mb' }));

app.get('/api/chat/health', (_req, res) => {
    res.json({ ok: true, model: MODEL });
});

// Hosts whose links the sidebar rewrites to the portal it is embedded in —
// whatever host the MCP tools build their links on.
const portalLinkAliases = (
    process.env.PORTAL_LINK_ALIASES || 'www.cbioportal.org,cbioportal.org'
)
    .split(',')
    .map(host => host.trim().toLowerCase())
    .filter(Boolean);

app.get('/api/chat/config', (_req, res) => {
    res.json({ portalLinkAliases });
});

app.get('/api/chat/models', (_req, res) => {
    res.json({ models: AVAILABLE_MODELS });
});

app.post('/api/chat/message', async (req, res) => {
    const { messages, model, pageHref, guidance, study } = req.body ?? {};
    if (!Array.isArray(messages)) {
        res.status(400).json({ error: 'messages (array) required' });
        return;
    }
    try {
        // Sent only when the sidebar has the guided assistant turned on.
        await runChat(
            messages,
            res,
            model,
            pageHref,
            guidance ? parseGuidanceContext(guidance) : undefined,
            parseStudyRequest(study)
        );
    } catch (err) {
        console.error('chat message failed:', err);
        if (!res.headersSent) {
            const message = err instanceof Error ? err.message : 'chat failed';
            res.status(500).json({ error: message });
        }
    }
});

// Classifies one message again, after its classification failed during the
// chat turn (the guided assistant's retry).
app.post('/api/chat/classify', async (req, res) => {
    const { message, model, pageHref, guidance } = req.body ?? {};
    if (typeof message !== 'string' || !message.trim() || !guidance) {
        res.status(400).json({ error: 'message and guidance required' });
        return;
    }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
        const classification = await runStandaloneClassification(
            message.trim().slice(0, 4000),
            parseGuidanceContext(guidance),
            typeof model === 'string' ? model : undefined,
            typeof pageHref === 'string' ? pageHref : undefined,
            controller.signal
        );
        res.json({ classification });
    } catch (err) {
        if (controller.signal.aborted) return;
        console.error('classification retry failed:', err);
        const text =
            err instanceof Error ? err.message : 'classification failed';
        res.status(500).json({ error: text });
    }
});

// The guided assistant's client-side events (slot edits, restores, topic
// changes), written to the same log as the classifications.
app.post('/api/chat/log', (req, res) => {
    const entry = parseClientEvent(req.body);
    if (!entry) {
        res.status(400).json({ error: 'unknown or malformed event' });
        return;
    }
    const written = logGuidanceEvent(entry);
    // The block's analysis report, written when it ends and again when the
    // participant's answer is recorded.
    if (
        (entry.event === 'block_end' || entry.event === 'task_answer') &&
        entry.participant &&
        entry.block
    ) {
        void written.then(() =>
            startBlockReport(entry.participant, entry.block ?? '')
        );
    }
    res.status(204).end();
});

function startBlockReport(participant: string, block: string): Promise<void> {
    return writeBlockReport(participant, block).then(
        path => console.log(`[study] block report written: ${path}`),
        err => console.error('[study] block report failed:', err)
    );
}

function queryText(value: unknown): string {
    return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}

// Whether the assistant can reply (key and credit), for the study panel to
// warn before a block starts.
app.get('/api/chat/study/ready', async (req, res) => {
    res.json(await checkModelReady(req.query.fresh === '1'));
});

// The blocks of a participant that have a report.
app.get('/api/chat/study/reports', async (req, res) => {
    const participant = queryText(req.query.participant);
    if (!participant) {
        res.status(400).json({ error: 'participant required' });
        return;
    }
    res.json({ blocks: await listBlockReports(participant) });
});

// One block's analysis report: shown in the browser, or downloaded with
// download=1.
app.get('/api/chat/study/report', async (req, res) => {
    const participant = queryText(req.query.participant);
    const block = queryText(req.query.block);
    if (!participant || !block) {
        res.status(400).json({ error: 'participant and block required' });
        return;
    }
    let text: string;
    try {
        text = await readFile(reportPath(participant, block), 'utf-8');
    } catch {
        res.status(404)
            .type('text/plain')
            .send(`No report yet for ${participant}, block ${block}.`);
        return;
    }
    if (req.query.download === '1') {
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${safeName(participant)}-block-${safeName(
                block
            )}-analysis.md"`
        );
    } else {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    res.send(text);
});

// One participant's study sessions, for the study panel's download: the
// timeline (format=md, the default), or the events as csv or jsonl.
app.get('/api/chat/study/export', async (req, res) => {
    const participant =
        typeof req.query.participant === 'string'
            ? req.query.participant.trim()
            : '';
    if (!participant) {
        res.status(400).json({ error: 'participant required' });
        return;
    }
    const format =
        req.query.format === 'csv' || req.query.format === 'jsonl'
            ? req.query.format
            : 'md';
    let text = '';
    try {
        text = await readFile(GUIDANCE_LOG_PATH, 'utf-8');
    } catch {
        /* no log yet: an empty export */
    }
    const lines = selectLines(parseLog(text), participant);
    const safe = participant.replace(/[^\w.-]+/g, '_');
    const [body, type, suffix] =
        format === 'csv'
            ? [linesToCsv(lines), 'text/csv', 'events.csv']
            : format === 'jsonl'
            ? [linesToJsonl(lines), 'application/x-ndjson', 'events.jsonl']
            : [
                  timelineMarkdown(participant, lines),
                  'text/markdown',
                  'timeline.md',
              ];
    res.setHeader('Content-Type', `${type}; charset=utf-8`);
    res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safe}-${suffix}"`
    );
    res.send(body);
});

app.post('/api/chat/report', async (req, res) => {
    const { messages, model } = req.body ?? {};
    if (!Array.isArray(messages)) {
        res.status(400).json({ error: 'messages (array) required' });
        return;
    }
    try {
        const report = await runReport(messages, model);
        res.json({ report });
    } catch (err) {
        console.error('report generation failed:', err);
        const message = err instanceof Error ? err.message : 'report failed';
        res.status(500).json({ error: message });
    }
});

app.post('/api/chat/title', async (req, res) => {
    const { text, model } = req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'text (string) required' });
        return;
    }
    try {
        const title = await runTitle(text, model);
        res.json({ title });
    } catch (err) {
        console.error('title generation failed:', err);
        const message = err instanceof Error ? err.message : 'title failed';
        res.status(500).json({ error: message });
    }
});

// Streamed as NDJSON, one { title, prompt } per line, so each pill can show as
// soon as it is complete.
app.post('/api/chat/followups', async (req, res) => {
    const { question, answer, href, details } = req.body ?? {};
    if (typeof question !== 'string' || typeof answer !== 'string') {
        res.status(400).json({
            error: 'question and answer (strings) required',
        });
        return;
    }
    // Also fires once the response ends normally, when nothing is left to stop.
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
        const followups = runFollowups(
            {
                question,
                answer,
                href: typeof href === 'string' ? href : '',
                details: details ?? { available: false },
            },
            controller.signal
        );
        for await (const followup of followups) {
            if (!res.headersSent) {
                res.writeHead(200, {
                    'Content-Type': 'application/x-ndjson',
                    'Cache-Control': 'no-cache',
                    'X-Accel-Buffering': 'no',
                });
            }
            res.write(`${JSON.stringify(followup)}\n`);
        }
        res.end();
    } catch (err) {
        if (controller.signal.aborted) return;
        console.error('follow-ups generation failed:', err);
        if (res.headersSent) {
            res.end();
            return;
        }
        const message =
            err instanceof Error ? err.message : 'follow-ups failed';
        res.status(500).json({ error: message });
    }
});

app.post('/api/chat/highlights', async (req, res) => {
    const { question, href, pageType, candidates, model } = req.body ?? {};
    if (typeof question !== 'string' || !question.trim()) {
        res.status(400).json({ error: 'question (string) required' });
        return;
    }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
        const result = await runHighlights(
            {
                question: question.trim(),
                href: typeof href === 'string' ? href : '',
                pageType: typeof pageType === 'string' ? pageType : 'unknown',
                candidates: parseCandidates(candidates),
            },
            model,
            controller.signal
        );
        res.json(result);
    } catch (err) {
        if (controller.signal.aborted) return;
        console.error('highlights generation failed:', err);
        const message =
            err instanceof Error ? err.message : 'highlights failed';
        res.status(500).json({ error: message });
    }
});

app.use('/chat-sidebar', express.static(SIDEBAR_DIST));

app.listen(PORT, HOST, () => {
    console.log(
        `chat-sidebar-server listening on http://${HOST}:${PORT} (model: ${MODEL})`
    );
});
