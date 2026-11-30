import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    describeLine,
    linesToCsv,
    parseLog,
    selectLines,
    timelineMarkdown,
} from './studyExport.js';

const base = {
    participant: 'P01',
    session_id: 's1',
    condition: 'chat',
    block: '1',
};
const LOG = [
    {
        ...base,
        at: '2026-11-27T10:00:00.000Z',
        event: 'block_start',
        payload: { topic: 'KRAS · lung' },
    },
    {
        ...base,
        at: '2026-11-27T10:00:05.000Z',
        event: 'page_view',
        payload: { page_type: 'study', summary: 'Study View: LUAD' },
    },
    {
        ...base,
        at: '2026-11-27T10:00:09.000Z',
        event: 'ui_click',
        payload: { label: 'button "Compare"', page_type: 'study' },
    },
    {
        ...base,
        at: '2026-11-27T10:00:20.000Z',
        event: 'chat_turn',
        payload: {
            user_message: 'How often is KRAS mutated?',
            reply: 'In 32% of samples.',
            latency_ms: 8000,
            tool_calls: [{ tool: 'gene_frequency' }],
            usage: { inputTokens: 1000, outputTokens: 50 },
        },
    },
    {
        ...base,
        at: '2026-11-27T10:01:00.000Z',
        event: 'chat_turn',
        payload: {
            user_message:
                'On the page, I narrowed the cohort to Female. What does this change for my question?',
            reply: 'Now 30%.',
            latency_ms: 4000,
            usage: { inputTokens: 500, outputTokens: 20 },
        },
    },
    {
        ...base,
        at: '2026-11-27T10:05:00.000Z',
        event: 'task_answer',
        payload: {
            final_question: 'Is KRAS more often mutated in women?',
            findings: 'Slightly.',
        },
    },
    {
        ...base,
        at: '2026-11-27T10:05:01.000Z',
        event: 'block_end',
        payload: {},
    },
    {
        at: '2026-11-27T10:06:00.000Z',
        event: 'page_view',
        participant: 'P02',
        session_id: 's2',
        payload: {},
    },
];
const JSONL = LOG.map(l => JSON.stringify(l)).join('\n') + '\nnot json\n';

test('selects one participant, oldest first, skipping malformed lines', () => {
    const lines = selectLines(parseLog(JSONL), 'P01');
    assert.equal(lines.length, 7);
    assert.equal(lines[0].event, 'block_start');
});

test('the timeline summarizes each block and lists its events', () => {
    const md = timelineMarkdown('P01', selectLines(parseLog(JSONL), 'P01'));
    assert.match(md, /## Block 1: Chat only \(KRAS · lung\)/);
    assert.match(md, /Messages typed by the participant \| 1 \|/);
    assert.match(md, /Page steps sent to the chat \| 1 \|/);
    assert.match(md, /Tokens \(in \/ out\) \| 1500 \/ 70 \|/);
    assert.match(
        md,
        /\*\*Final question:\*\* Is KRAS more often mutated in women\?/
    );
    assert.match(md, /\[click\] button "Compare"/);
    assert.match(md, /tools: gene_frequency/);
    assert.doesNotMatch(md, /P02/);
});

test('a page step is shown as sent by the sidebar, not typed', () => {
    const line = describeLine(LOG[4] as any)!;
    assert.match(line, /Sidebar sent the page step/);
});

test('the CSV has the condition, block and chat columns', () => {
    const csv = linesToCsv(selectLines(parseLog(JSONL), 'P01'));
    const header = csv.split('\n')[0].split(',');
    for (const col of [
        'condition',
        'block',
        'user_message',
        'reply',
        'tokens_in',
    ]) {
        assert.ok(header.includes(col), col);
    }
    assert.match(csv, /How often is KRAS mutated\?/);
});
