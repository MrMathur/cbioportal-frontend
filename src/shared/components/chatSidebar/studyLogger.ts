import { comparer, IReactionDisposer, reaction } from 'mobx';
import { getBrowserWindow } from 'cbioportal-frontend-commons';
import {
    getCurrentContextHref,
    getCurrentPageDetails,
    isCurrentPageDetailsPending,
    PageDetails,
} from './pageDetails';
import { logStudyEvent, studySession } from './studySession';

// What the participant does on the portal itself, logged in every study
// condition: each page they settle on (with its filters and query) and each
// click on a control. Typed text is never logged, only what was clicked.

function summary(details: PageDetails): string {
    if (!details.available) return '';
    switch (details.pageType) {
        case 'study':
            return `Study View, tab ${details.currentTab}: ${
                details.selectedSampleCount
            } samples${details.isFiltered ? ' (filtered)' : ''}`;
        case 'results':
            return `Results View, tab ${
                details.currentTab
            }: ${details.oqlText.replace(/\s+/g, ' ')} (${
                details.sampleCount
            } samples)`;
        case 'groupComparison':
            return `Group Comparison: ${details.groups
                .map(g => `${g.name} (${g.sampleCount})`)
                .join(' vs ')}`;
        case 'studySelection':
            return `Home, ${
                details.step === 'genes' ? 'gene query form' : 'study list'
            }: ${details.selectedStudyIds.length} studies ticked${
                details.selectedStudyIds.length
                    ? ` (${details.selectedStudyIds.slice(0, 5).join(', ')})`
                    : ''
            }`;
        case 'patient':
            return `Patient View, tab ${details.currentTab}${
                details.cancerType ? `: ${details.cancerType}` : ''
            }`;
    }
}

function readPage(): { href: string; details: PageDetails } | undefined {
    try {
        if (isCurrentPageDetailsPending()) return undefined;
        return {
            href: getCurrentContextHref(),
            details: getCurrentPageDetails(),
        };
    } catch {
        return undefined;
    }
}

function pageType(): string {
    try {
        const details = getCurrentPageDetails();
        return details.available ? details.pageType : '';
    } catch {
        return '';
    }
}

const MAX_LABEL = 120;
const PAGE_SETTLE_MS = 1500;

// A readable name for the clicked control: its label, text or title.
function describeTarget(target: Element): string | undefined {
    const control = target.closest(
        'button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], input, select, label, th, li, svg [data-test], [data-test]'
    );
    if (!control) return undefined;
    // Clicks on the study panel are the researcher's, not the participant's.
    if (control.closest('.study-panel')) return undefined;
    const tag = control.tagName.toLowerCase();
    const role = control.getAttribute('role') ?? tag;
    const name =
        control.getAttribute('aria-label') ||
        control.getAttribute('data-test') ||
        control.getAttribute('title') ||
        (control instanceof HTMLInputElement
            ? `${control.type} ${control.name || control.placeholder || ''}`
            : control.textContent) ||
        '';
    const text = name.replace(/\s+/g, ' ').trim();
    if (!text) return undefined;
    return `${role} "${text.slice(0, MAX_LABEL)}"`;
}

export class StudyLogger {
    private dispose?: IReactionDisposer;
    private lastKey = '';
    private settleTimer: ReturnType<typeof setTimeout> | undefined;

    start() {
        this.stop();
        const routingStore = getBrowserWindow().routingStore;
        // A page is logged once it has held still for a moment, so the
        // states it passes through while loading are left out; and again
        // for each new session (a block started, the condition switched).
        this.dispose = reaction(
            () => {
                void routingStore?.location;
                return {
                    page: readPage(),
                    session: studySession.running ? studySession.sessionId : '',
                };
            },
            ({ page, session }) => {
                clearTimeout(this.settleTimer);
                if (!page || !session) return;
                const key = `${session}|${page.href}`;
                if (key === this.lastKey) return;
                this.settleTimer = setTimeout(() => {
                    this.lastKey = key;
                    logStudyEvent('page_view', {
                        href: page.href,
                        page_type: page.details.available
                            ? page.details.pageType
                            : 'other',
                        summary: summary(page.details),
                    });
                }, PAGE_SETTLE_MS);
            },
            { equals: comparer.structural, fireImmediately: true }
        );
        document.addEventListener('click', this.onClick, true);
    }

    stop() {
        clearTimeout(this.settleTimer);
        this.dispose?.();
        this.dispose = undefined;
        document.removeEventListener('click', this.onClick, true);
    }

    private onClick = (e: MouseEvent) => {
        if (!(e.target instanceof Element)) return;
        const label = describeTarget(e.target);
        if (!label) return;
        logStudyEvent('ui_click', { label, page_type: pageType() });
    };
}

let lastHover = { key: '', at: 0 };

/** A badge on the page hovered; repeats within a few seconds are one. */
export function logBadgeHover(key: string | null): void {
    if (!key) return;
    const now = Date.now();
    if (key === lastHover.key && now - lastHover.at < 3000) return;
    lastHover = { key, at: now };
    logStudyEvent('badge_hover', { key, page_type: pageType() });
}
