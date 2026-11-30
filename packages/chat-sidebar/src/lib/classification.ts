// Mirrors the server's classification.ts (codebook version 5): the
// classification streamed as a `data-classification` part before each guided
// reply.

export const CODEBOOK_VERSION = 6;

export const SLOT_NAMES = [
    'cohort',
    'study',
    'entity',
    'measure',
    'groups',
    'filter',
] as const;
export type SlotName = typeof SLOT_NAMES[number];

export type SlotStatus = 'specified' | 'ambiguous' | 'missing';
export type SlotSource = 'chat' | 'user' | 'page';
export type Move = 'same' | 'refine' | 'broaden' | 'sibling' | 'new';
export type Goal = 'explore' | 'describe' | 'explain' | 'confirm';

export interface Slot {
    status: SlotStatus;
    value: string | null;
    options: string[];
    source: SlotSource;
}

export type Slots = Record<SlotName, Slot>;

export interface Classification {
    codebook_version: number;
    request_type: 'data' | 'interface' | 'catalog' | 'out_of_scope';
    oos_subtype: 'knowledge' | 'software' | 'coding' | 'critique' | null;
    goal: Goal | null;
    slots: Slots;
    needs_groups: boolean;
    core_slots: SlotName[];
    level: 'L1' | 'L2' | 'L3' | 'L4' | null;
    guidance_degree: string;
    // The parts that put a data question at L2 or L3, e.g. "cohort:missing".
    gaps?: string[];
    needs_external_knowledge?: boolean;
    multi_part: boolean;
    // The separate answers a multi-part message asks for; empty otherwise.
    parts?: string[];
    // Each part's answerability, in the order of parts.
    part_answerability?: ('ui' | 'custom' | 'unavailable')[];
    answerability: 'ui' | 'custom' | 'unavailable';
    move: Move | null;
    // Whether the study open on the page fits the question (its study and
    // filters count as fixed).
    open_study_applies?: boolean;
    // The message reported a change the user made on the page: a filter
    // change, or (page_navigation) another step such as ticking studies or
    // opening a page.
    from_page?: boolean;
    page_navigation?: boolean;
    drafts: {
        broad_aim: string;
        working_question: string;
        concrete_analysis: string;
    };
    // For an exploring question: working questions the user may pick.
    question_suggestions?: string[];
    rationale: string;
    checks: string[];
    message: string;
}

export function isClassification(value: unknown): value is Classification {
    const c = value as Partial<Classification> | null;
    return (
        !!c &&
        c.codebook_version === CODEBOOK_VERSION &&
        typeof c.request_type === 'string' &&
        !!c.slots &&
        SLOT_NAMES.every(n => typeof c.slots?.[n]?.status === 'string') &&
        !!c.drafts
    );
}

export const SLOT_LABELS: Record<SlotName, string> = {
    cohort: 'Cohort',
    study: 'Study',
    entity: 'Gene / alteration',
    measure: 'What to learn',
    groups: 'Groups to compare',
    filter: 'Filters',
};

export function emptySlots(): Slots {
    const slots = {} as Slots;
    for (const name of SLOT_NAMES) {
        slots[name] = {
            status: 'missing',
            value: null,
            options: [],
            source: 'chat',
        };
    }
    return slots;
}

// What the chat asks the user for after this message, all at once: every
// slot a runnable analysis needs (the core slots, and the study) that is
// missing or ambiguous. None for an overview or a non-data request.
export function askedSlotsOf(c: Classification): SlotName[] {
    if (c.core_slots.length === 0) return [];
    const asked = c.core_slots.filter(n => c.slots[n].status !== 'specified');
    if (c.slots.study.status !== 'specified' && !asked.includes('study')) {
        asked.push('study');
    }
    return asked;
}
