import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockLines, blockReportMarkdown } from './blockReport.js';
import { errorKind, errorMessage } from './errors.js';
import { LogLine } from './studyExport.js';

const line = (
    at: string,
    event: string,
    extra: Partial<LogLine> = {}
): LogLine => ({
    at: `2026-12-11T10:${at}.000Z`,
    event,
    participant: 'P01',
    block: '2',
    condition: 'prototype',
    session_id: 's2',
    payload: {},
    ...extra,
});

test('blockLines keeps the latest run of the block, with its answer', () => {
    const lines = [
        line('00:00', 'block_start', { session_id: 'old' }),
        line('01:00', 'block_end', { session_id: 'old' }),
        line('02:00', 'block_start', { payload: { topic: 'EGFR · LUAD' } }),
        line('03:00', 'page_view'),
        line('04:00', 'condition_change', { session_id: 's3' }),
        line('05:00', 'block_end', { session_id: 's3' }),
        line('06:00', 'task_answer', { session_id: 's3' }),
        line('03:30', 'page_view', { participant: 'P02' }),
        line('03:40', 'page_view', { block: '1' }),
    ];
    const got = blockLines(lines, 'P01', '2');
    assert.deepEqual(
        got.map(l => l.at.slice(14, 19)),
        ['02:00', '03:00', '04:00', '05:00', '06:00']
    );
});

test('blockLines is empty for a block that never started', () => {
    assert.deepEqual(blockLines([line('00:00', 'page_view')], 'P01', '2'), []);
});

test('the analysis report has the block header and its log', () => {
    const lines = [
        line('00:00', 'block_start', {
            condition: 'dashboard',
            payload: { topic: 'IDH1 · LGG' },
        }),
        line('01:00', 'block_end', { condition: 'dashboard' }),
    ];
    const report = blockReportMarkdown('P01', '2', lines);
    assert.match(report, /^# Analysis report: participant P01, block 2/);
    assert.match(report, /Condition: Dashboard only/);
    assert.match(report, /Topic: IDH1 · LGG/);
    assert.match(report, /## Block 2: Dashboard only/);
    assert.match(report, /Block ended/);
    assert.doesNotMatch(report, /Session log/);
});

test('errorKind tells the causes apart', () => {
    const api = (statusCode: number, message: string) =>
        Object.assign(new Error(message), { statusCode });
    assert.equal(
        errorKind(
            api(
                400,
                'Your credit balance is too low to access the Anthropic API.'
            )
        ),
        'no_credit'
    );
    assert.equal(errorKind(api(401, 'invalid x-api-key')), 'auth');
    assert.equal(errorKind(api(429, 'rate limited')), 'rate_limit');
    assert.equal(errorKind(api(529, 'Overloaded')), 'overloaded');
    assert.equal(
        errorKind({ lastError: api(429, 'rate limited') }),
        'rate_limit'
    );
    assert.equal(errorKind(new Error('boom')), 'other');
    assert.match(errorMessage(api(401, 'x')), /tell the researcher/);
});
