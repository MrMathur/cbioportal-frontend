import { action, computed, makeObservable, observable } from 'mobx';
import { getChatServerBase } from './chatServerBase';

// The user study's current block, set in the study panel (StudyPanel.tsx):
// participant, block number, topic and condition. Kept in localStorage so a
// reload stays in the block. Every block gets its own session id, which ties
// its log events together and starts the sidebar on a new chat.

export type StudyCondition = 'dashboard' | 'chat' | 'prototype';

export const STUDY_CONDITIONS: { value: StudyCondition; label: string }[] = [
    { value: 'dashboard', label: 'Dashboard only' },
    { value: 'chat', label: 'Chat only' },
    { value: 'prototype', label: 'Sidebar prototype' },
];

const STORAGE_KEY = 'chat-sidebar:study';

interface StoredStudy {
    // Off: the full prototype for everyday use, with no conditions or logs.
    studyMode: boolean;
    participant: string;
    block: string;
    topic: string;
    condition: StudyCondition;
    sessionId: string;
    // Whether the block was started and not yet ended.
    running: boolean;
    // Whether a block has ended and its answer may still be recorded.
    ended: boolean;
}

function isCondition(v: unknown): v is StudyCondition {
    return v === 'dashboard' || v === 'chat' || v === 'prototype';
}

function newSessionId(): string {
    try {
        return crypto.randomUUID();
    } catch {
        return `${Date.now()}-${Math.random()
            .toString(36)
            .slice(2)}`;
    }
}

function readStored(): StoredStudy {
    const fallback: StoredStudy = {
        studyMode: true,
        participant: '',
        block: '1',
        topic: '',
        condition: 'prototype',
        sessionId: newSessionId(),
        running: false,
        ended: false,
    };
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
        if (!saved || typeof saved !== 'object') return fallback;
        return {
            studyMode: saved.studyMode !== false,
            participant:
                typeof saved.participant === 'string' ? saved.participant : '',
            block: typeof saved.block === 'string' ? saved.block : '1',
            topic: typeof saved.topic === 'string' ? saved.topic : '',
            condition: isCondition(saved.condition)
                ? saved.condition
                : 'prototype',
            sessionId:
                typeof saved.sessionId === 'string' && saved.sessionId
                    ? saved.sessionId
                    : fallback.sessionId,
            running: saved.running === true,
            ended: saved.ended === true,
        };
    } catch {
        return fallback;
    }
}

class StudySessionStore {
    @observable studyMode: boolean;
    @observable participant: string;
    @observable block: string;
    @observable topic: string;
    @observable condition: StudyCondition;
    @observable sessionId: string;
    @observable running: boolean;
    @observable ended: boolean;

    constructor() {
        const saved = readStored();
        this.studyMode = saved.studyMode;
        this.participant = saved.participant;
        this.block = saved.block;
        this.topic = saved.topic;
        this.condition = saved.condition;
        this.sessionId = saved.sessionId;
        this.running = saved.running;
        this.ended = saved.ended;
        makeObservable(this);
    }

    private save() {
        try {
            localStorage.setItem(
                STORAGE_KEY,
                JSON.stringify({
                    studyMode: this.studyMode,
                    participant: this.participant,
                    block: this.block,
                    topic: this.topic,
                    condition: this.condition,
                    sessionId: this.sessionId,
                    running: this.running,
                    ended: this.ended,
                })
            );
        } catch {
            /* the block lasts until the page reloads */
        }
    }

    /** The condition in effect: outside study mode, the full prototype. */
    @computed get activeCondition(): StudyCondition {
        return this.studyMode ? this.condition : 'prototype';
    }

    /** Turns study mode on or off; leaving it ends a running block. */
    @action
    setStudyMode(on: boolean) {
        if (on === this.studyMode) return;
        if (!on) this.endBlock();
        this.studyMode = on;
        this.sessionId = newSessionId();
        this.save();
    }

    /** Starts a block: a new session (and chat), logged as block_start. */
    @action
    startBlock(fields: {
        participant: string;
        block: string;
        topic: string;
        condition: StudyCondition;
    }) {
        if (this.running) this.endBlock();
        this.participant = fields.participant.trim();
        this.block = fields.block.trim();
        this.topic = fields.topic.trim();
        this.condition = fields.condition;
        this.sessionId = newSessionId();
        this.running = true;
        this.ended = false;
        this.save();
        logStudyEvent('block_start', {
            topic: this.topic,
            href: window.location.href,
        });
    }

    @action
    endBlock() {
        if (!this.running) return;
        logStudyEvent('block_end', { href: window.location.href });
        this.running = false;
        this.ended = true;
        this.save();
    }

    /** Switches the condition within the block, starting a new chat. */
    @action
    setCondition(condition: StudyCondition) {
        if (condition === this.condition) return;
        const old = this.condition;
        this.condition = condition;
        this.sessionId = newSessionId();
        this.save();
        logStudyEvent('condition_change', {
            old_value: old,
            new_value: condition,
        });
    }

    /** The participant's answer, recorded once the block has ended. */
    recordAnswer(finalQuestion: string, findings: string) {
        if (!this.ended) return;
        logStudyEvent(
            'task_answer',
            {
                final_question: finalQuestion.trim(),
                findings: findings.trim(),
            },
            true
        );
    }

    /** A block's report, written by the chat server when the block ends. */
    reportUrl(block: string, download = false): string {
        const params = new URLSearchParams({
            participant: this.participant,
            block,
        });
        if (download) params.set('download', '1');
        return `${getChatServerBase()}/api/chat/study/report?${params}`;
    }

    exportUrl(format: 'md' | 'csv' | 'jsonl'): string {
        const params = new URLSearchParams({
            participant: this.participant,
            format,
        });
        return `${getChatServerBase()}/api/chat/study/export?${params}`;
    }
}

export const studySession = new StudySessionStore();

/**
 * Writes an event of the study to the chat server's research log, in every
 * condition (the dashboard-only one has no sidebar to log through). Only
 * while a block runs, except the answer recorded after it.
 */
export function logStudyEvent(
    event: string,
    payload: Record<string, unknown>,
    // For the answer recorded after the block ended, under its session.
    afterEnd = false
): void {
    if (!studySession.running && !afterEnd) return;
    fetch(`${getChatServerBase()}/api/chat/log`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            event,
            sessionId: studySession.sessionId,
            participant: studySession.participant,
            condition: studySession.condition,
            block: studySession.block,
            threadId: '',
            payload,
        }),
        keepalive: true,
    }).catch(err => {
        console.warn('[study] log failed', err);
    });
}
