import { getCatalog, getStudyContext } from './catalog';
import { PageEvent } from './page-events';
import {
    describeNavigation,
    PageView,
    pageViewOf,
    samePage,
} from './pageNavigation';
import { filterKeysFromHref, slotsFromPage } from './pageSlots';
import { studyIdsFromHref } from './pageStudies';
import { takeExpectedPageView } from './researchQuestion';
import { pageActionMove, PAGE_UPDATE_PREFIX } from './topics';

// The user's own steps on the page in the chat-only condition, which has no
// research question to record them in: another page or study opened, or the
// Study View filters changed. Worded like the guided sidebar's page steps
// (topics.ts), so the chat answers them the same way. Steps the sidebar
// itself caused (the assistant's go_to_page) are left out.

export interface ChatOnlyStep {
    id: number;
    text: string;
    href: string;
    kind: 'navigation' | 'filters';
}

let lastView: PageView | undefined;
let lastPage:
    | { href: string; study: string; keys: string[] | null }
    | undefined;
let latest: ChatOnlyStep | undefined;
let nextId = 1;
const listeners = new Set<() => void>();

export function subscribeToChatOnlySteps(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function getLatestChatOnlyStep(): ChatOnlyStep | undefined {
    return latest;
}

function setStep(step: Omit<ChatOnlyStep, 'id'>): void {
    latest = { ...step, id: nextId++ };
    for (const listener of listeners) listener();
}

function studyName(id: string): string {
    return getCatalog()?.studies.find(s => s.studyId === id)?.name ?? id;
}

function filterText(event: PageEvent): string {
    const slots = slotsFromPage(
        event.href,
        event.details,
        getCatalog(),
        getStudyContext()
    );
    return [
        slots.cohort,
        slots.filter,
        slots.entity && `genes: ${slots.entity}`,
    ]
        .filter(Boolean)
        .join('; ');
}

/** Called with every settled page the host reports. */
export function recordChatOnlyPage(event: PageEvent): void {
    if (event.pending) return;
    const ownStep = takeExpectedPageView();

    const view = pageViewOf(event.href, event.details);
    if (view) {
        const before = lastView;
        lastView = view;
        if (before && !samePage(before, view)) {
            const did = ownStep
                ? undefined
                : describeNavigation(before, view, studyName);
            if (did) {
                setStep({
                    kind: 'navigation',
                    href: event.href,
                    text: `${PAGE_UPDATE_PREFIX}${did}. What does this mean for my question, and what should I do here?`,
                });
            }
        }
    }

    const previous = lastPage;
    const current = {
        href: event.href,
        study: [...studyIdsFromHref(event.href)].sort().join(','),
        keys: filterKeysFromHref(event.href),
    };
    lastPage = current;
    if (
        ownStep ||
        !previous ||
        previous.href === current.href ||
        !current.keys ||
        !previous.keys ||
        !current.study ||
        current.study !== previous.study
    ) {
        return;
    }
    const move = pageActionMove(previous.keys, current.keys);
    if (!move) return;
    const filters = filterText(event);
    const change =
        move === 'refine'
            ? `narrowed the cohort to ${filters}`
            : move === 'broaden'
            ? filters
                ? `widened the cohort to ${filters}`
                : 'removed the filters'
            : filters
            ? `changed the filters to ${filters}`
            : 'changed the filters';
    setStep({
        kind: 'filters',
        href: event.href,
        text: `${PAGE_UPDATE_PREFIX}${change}. What does this change for my question?`,
    });
}
