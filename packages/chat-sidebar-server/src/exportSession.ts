// Exports one participant's study sessions for analysis:
//   pnpm run export-session <participant> [log.jsonl]
// Writes logs/sessions/<participant>/ with <participant>-timeline.md (a
// summary and timeline per block), -events.csv and -events.jsonl.

import './env.js';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { GUIDANCE_LOG_PATH } from './guidanceLog.js';
import {
    linesToCsv,
    linesToJsonl,
    parseLog,
    selectLines,
    timelineMarkdown,
} from './studyExport.js';

const [participant, input = GUIDANCE_LOG_PATH] = process.argv.slice(2);
if (!participant) {
    console.error('usage: export-session <participant> [log.jsonl]');
    process.exit(1);
}
const lines = selectLines(parseLog(readFileSync(input, 'utf-8')), participant);
const dir = join(dirname(input), 'sessions', participant);
mkdirSync(dir, { recursive: true });
const base = join(dir, participant);
writeFileSync(`${base}-timeline.md`, timelineMarkdown(participant, lines));
writeFileSync(`${base}-events.csv`, linesToCsv(lines));
writeFileSync(`${base}-events.jsonl`, linesToJsonl(lines));
console.error(`wrote ${lines.length} events for ${participant} to ${dir}`);
