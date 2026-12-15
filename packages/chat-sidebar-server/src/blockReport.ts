// The analysis report written when a study block ends, in every condition:
// the block's summary and timeline from the research log (portal and
// assistant events, and the participant's answer once it is recorded). For
// the researcher only; saved next to the log, one file per participant and
// block. Needs no model call.

import { mkdir, readFile, readdir, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { GUIDANCE_LOG_PATH } from './guidanceLog.js';
import { LogLine, parseLog, timelineMarkdown } from './studyExport.js';

export const REPORTS_DIR =
    process.env.STUDY_REPORTS_DIR ||
    join(dirname(GUIDANCE_LOG_PATH), 'reports');

export function safeName(text: string): string {
    return text.replace(/[^\w.-]+/g, '_').slice(0, 80) || '_';
}

export function reportPath(participant: string, block: string): string {
    return join(
        REPORTS_DIR,
        safeName(participant),
        `block-${safeName(block)}.md`
    );
}

/**
 * The lines of the participant's latest run of a block: from its last
 * block_start on, across any condition switches (each a session of its own),
 * including the answer recorded after the block ended.
 */
export function blockLines(
    lines: LogLine[],
    participant: string,
    block: string
): LogLine[] {
    const mine = lines
        .filter(l => l.participant === participant && l.block === block)
        .sort((a, b) => a.at.localeCompare(b.at));
    let start = -1;
    mine.forEach((l, i) => {
        if (l.event === 'block_start') start = i;
    });
    return start < 0 ? [] : mine.slice(start);
}

const CONDITION_LABELS: Record<string, string> = {
    dashboard: 'Dashboard only',
    chat: 'Chat only',
    prototype: 'Sidebar prototype',
};

export function blockReportMarkdown(
    participant: string,
    block: string,
    lines: LogLine[],
    generatedAt = new Date()
): string {
    const conditions = [
        ...new Set(lines.map(l => l.condition).filter(Boolean)),
    ] as string[];
    const start = lines.find(l => l.event === 'block_start');
    const topic =
        typeof start?.payload?.topic === 'string' ? start.payload.topic : '';
    // The timeline's own title is replaced by this report's.
    const timeline = timelineMarkdown(participant, lines)
        .split('\n')
        .slice(1)
        .join('\n')
        .trim();
    return [
        `# Analysis report: participant ${participant}, block ${block}`,
        '',
        `- Condition: ${conditions
            .map(c => CONDITION_LABELS[c] ?? c)
            .join(' → ') || '–'}`,
        `- Topic: ${topic || '–'}`,
        `- Written: ${generatedAt.toISOString()}`,
        '',
        timeline,
        '',
    ].join('\n');
}

/** Writes the block's analysis report from the research log. */
export async function writeBlockReport(
    participant: string,
    block: string
): Promise<string> {
    let text = '';
    try {
        text = await readFile(GUIDANCE_LOG_PATH, 'utf-8');
    } catch {
        /* no log yet */
    }
    const lines = blockLines(parseLog(text), participant, block);
    const path = reportPath(participant, block);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
        path,
        blockReportMarkdown(participant, block, lines),
        'utf-8'
    );
    return path;
}

/** The participant's block reports on disk, by block. */
export async function listBlockReports(participant: string): Promise<string[]> {
    try {
        const files = await readdir(join(REPORTS_DIR, safeName(participant)));
        return files
            .map(f => /^block-(.+)\.md$/.exec(f)?.[1])
            .filter((b): b is string => !!b)
            .sort();
    } catch {
        return [];
    }
}
