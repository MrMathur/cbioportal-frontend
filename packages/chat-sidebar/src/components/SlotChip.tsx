import { FC, FormEvent, useState } from 'react';
import {
    CircleHelpIcon,
    MessageCircleIcon,
    MousePointerClickIcon,
    PencilIcon,
    PlusIcon,
    SparklesIcon,
    XIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import { Slot, SLOT_LABELS, SlotName } from '@/lib/classification';
import { getCatalog } from '@/lib/catalog';
import {
    resolveStudyText,
    searchStudyGroups,
    studyLabel,
} from '@/lib/catalogMatch';
import { SuggestionGroup } from '@/lib/slotSuggestions';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

// One slot of the concrete analysis. Specified slots show their value;
// ambiguous ones are flagged and open their options; missing ones are empty
// and open the follow-up question. Every slot can be edited.

export const SLOT_PROMPTS: Record<SlotName, string> = {
    cohort: 'Which patients: which cancer type, or the whole study?',
    study: 'Which dataset (study) should the analysis use?',
    entity: 'Which gene, alteration or clinical attribute?',
    measure: 'What do you want to learn about it?',
    groups: 'Which groups should be compared?',
    filter: 'Should the patients be restricted (e.g. sex: female)?',
};

// Chip labels, short so the six chips fit on fewer lines; the full name is in
// the chip's tooltip and its popover.
const SHORT_LABELS: Record<SlotName, string> = {
    cohort: 'Cohort',
    study: 'Study',
    entity: 'Gene',
    measure: 'Measure',
    groups: 'Groups to compare',
    filter: 'Filter',
};

const SOURCE_LABELS: Record<Slot['source'], string> = {
    chat: 'from your message',
    user: 'set by you',
    page: 'from the page',
};

// Shown when hovering a filled chip: where its value came from, and whether
// it can still change.
const SOURCE_HINTS: Record<Slot['source'], string> = {
    chat:
        'Taken from your messages by the chat. It may change as the conversation goes on.',
    page:
        'Taken from what you selected on the portal. It changes when you change the page.',
    user:
        'You set this here. The chat and the page leave it as it is until you change it.',
};

const SOURCE_ICONS: Record<Slot['source'], typeof MessageCircleIcon> = {
    chat: MessageCircleIcon,
    page: MousePointerClickIcon,
    user: PencilIcon,
};

/** What the chips' colours and outlines mean, shown under the chips. */
export const SlotLegend: FC = () => (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] leading-4 text-muted-foreground">
        <span className="inline-flex items-center gap-1">
            <span className="inline-flex size-3 items-center justify-center rounded-full border border-yellow-500 bg-yellow-100 dark:bg-yellow-900/50">
                <CircleHelpIcon className="size-2.5 text-yellow-700 dark:text-yellow-300" />
            </span>
            Needed: missing or unclear
        </span>
        <span className="inline-flex items-center gap-1">
            <span className="size-3 rounded-full border border-[#3786c2]/30 bg-[#3786c2]/10" />
            Set
        </span>
        <span className="inline-flex items-center gap-1">
            <span className="size-3 rounded-full border border-dashed border-muted-foreground/50" />
            Optional
        </span>
    </div>
);

interface Props {
    name: SlotName;
    slot: Slot;
    core: boolean;
    // The chat is asking the user for this slot (askedSlotsOf).
    asked: boolean;
    // The cohort chosen, which the study search looks within first.
    cohort?: string;
    // Choices that fit the other slots first, then other useful ones.
    suggestions: SuggestionGroup[];
    onSet: (value: string | null, via: 'option' | 'typed' | 'cleared') => void;
    onAsk: () => void;
}

export const SlotChip: FC<Props> = ({
    name,
    slot,
    core,
    asked,
    cohort,
    suggestions,
    onSet,
    onAsk,
}) => {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState('');
    const label = SLOT_LABELS[name];
    // Yellow with a question mark: ambiguous, or missing while the chat asks
    // for it.
    const needsAnswer =
        slot.status === 'ambiguous' || (slot.status === 'missing' && asked);
    const hasValue = slot.status !== 'missing' && Boolean(slot.value);
    const SourceIcon = SOURCE_ICONS[slot.source];

    const choose = (
        value: string | null,
        via: 'option' | 'typed' | 'cleared'
    ) => {
        onSet(value, via);
        setOpen(false);
        setDraft('');
    };

    // The study slot searches the portal's studies as the user types, and a
    // typed name that matches one study stores that study, so the portal can
    // open it.
    const catalog = name === 'study' ? getCatalog() : undefined;
    const typed = draft.trim();
    const searching =
        catalog !== undefined && typed.length >= 2 && typed !== slot.value;
    const found = searching
        ? searchStudyGroups(catalog, typed, cohort)
        : { inCohort: [], others: [] };
    const studyResults = [...found.inCohort, ...found.others];

    const submit = (e: FormEvent) => {
        e.preventDefault();
        if (!typed) return;
        const resolved = catalog
            ? resolveStudyText(catalog, typed, cohort)
            : undefined;
        choose(resolved ?? typed, resolved ? 'option' : 'typed');
    };

    const options = slot.status === 'ambiguous' ? slot.options : [];
    // Typed words search the studies (the cohort's first); otherwise the
    // chat's options for an empty slot lead, then the suggestions.
    const pickGroups: SuggestionGroup[] = searching
        ? [
              {
                  title: cohort ? `For ${cohort}` : undefined,
                  items: found.inCohort.map(studyLabel),
              },
              {
                  title: found.inCohort.length ? 'Other studies' : undefined,
                  items: found.others.map(studyLabel),
              },
          ]
        : [
              {
                  title: 'Suggested by the chat',
                  items: slot.status === 'missing' ? slot.options : [],
              },
              ...suggestions,
          ];
    const shown = new Set<string>([...options, slot.value ?? '']);
    const picks = pickGroups
        .map(group => ({
            ...group,
            items: group.items.filter(item => {
                if (!item || shown.has(item)) return false;
                shown.add(item);
                return true;
            }),
        }))
        .filter(group => group.items.length > 0);

    return (
        <Popover
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (next) setDraft(hasValue ? slot.value ?? '' : '');
            }}
        >
            <TooltipProvider>
                <Tooltip>
                    <TooltipTrigger
                        render={
                            <PopoverTrigger
                                render={
                                    <button
                                        type="button"
                                        className={cn(
                                            'inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-left text-[11px] leading-4 transition-colors',
                                            slot.status === 'specified' &&
                                                'border-[#3786c2]/30 bg-[#3786c2]/10 text-foreground hover:bg-[#3786c2]/15',
                                            needsAnswer &&
                                                'border-yellow-500 bg-yellow-100 font-medium text-yellow-950 hover:bg-yellow-200 dark:bg-yellow-900/50 dark:text-yellow-100',
                                            // Not set: a plain outline for a part the
                                            // analysis needs (no question asked yet), a
                                            // dotted one for an optional part.
                                            slot.status === 'missing' &&
                                                !needsAnswer &&
                                                cn(
                                                    'bg-transparent text-muted-foreground hover:border-[#3786c2]/50 hover:text-foreground',
                                                    core
                                                        ? 'border-muted-foreground/40'
                                                        : 'border-dashed border-muted-foreground/50'
                                                )
                                        )}
                                    />
                                }
                            >
                                {needsAnswer ? (
                                    <CircleHelpIcon
                                        className="size-3 shrink-0 text-yellow-700 dark:text-yellow-300"
                                        aria-hidden
                                    />
                                ) : slot.status === 'missing' ? (
                                    <PlusIcon
                                        className="size-3 shrink-0"
                                        aria-hidden
                                    />
                                ) : hasValue ? (
                                    // Where a filled value came from: the chat, the user's
                                    // clicks on the page, or the user's edit in the box.
                                    <SourceIcon
                                        className="size-3 shrink-0 text-[#3786c2]"
                                        aria-hidden
                                    />
                                ) : null}
                                {needsAnswer && (
                                    <span className="sr-only">
                                        Needs your answer:{' '}
                                    </span>
                                )}
                                <span className="shrink-0 font-medium">
                                    {SHORT_LABELS[name]}
                                </span>
                                {hasValue && (
                                    <span className="min-w-0 truncate">
                                        : {slot.value}
                                    </span>
                                )}
                                {hasValue && (
                                    <span className="sr-only">
                                        {' '}
                                        ({SOURCE_LABELS[slot.source]})
                                    </span>
                                )}
                            </PopoverTrigger>
                        }
                    />
                    <TooltipContent
                        side="bottom"
                        align="start"
                        // Lets the pointer reach the chips the hint covers.
                        passThrough
                        className="pointer-events-none max-w-56 flex-col items-start gap-0.5"
                    >
                        <span className="font-semibold">
                            {label}
                            {hasValue ? `: ${slot.value}` : ''}
                        </span>
                        <span className="opacity-80">
                            {needsAnswer
                                ? 'Needs your answer: click to choose.'
                                : hasValue
                                ? SOURCE_HINTS[slot.source]
                                : core
                                ? 'Not set yet: needed to run the analysis. Click to add it.'
                                : 'Optional: click to add it.'}
                        </span>
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
            <PopoverContent align="start" className="w-64 p-2.5 text-xs">
                <p className="mb-1.5 font-medium text-foreground">
                    {slot.status === 'ambiguous'
                        ? `“${slot.value}” could mean several things. Which one?`
                        : SLOT_PROMPTS[name]}
                </p>
                {hasValue && (
                    <p className="mb-1.5 text-[11px] text-muted-foreground">
                        Now: {slot.value} · {SOURCE_LABELS[slot.source]}
                    </p>
                )}
                {options.length > 0 && (
                    <div className="mb-2 flex flex-col gap-1">
                        {options.map(option => (
                            <Button
                                key={option}
                                variant="outline"
                                size="xs"
                                className="h-auto justify-start py-1 text-left whitespace-normal"
                                onClick={() => choose(option, 'option')}
                            >
                                {option}
                            </Button>
                        ))}
                    </div>
                )}
                {searching && (
                    <p className="mb-1 text-[11px] text-muted-foreground">
                        {studyResults.length
                            ? 'Matching studies:'
                            : 'No study matches these words.'}
                    </p>
                )}
                {picks.map(group => (
                    <div
                        key={group.title ?? 'picks'}
                        className="mb-2 flex flex-col gap-1"
                    >
                        {group.title && picks.length > 1 && (
                            <span className="text-[10px] text-muted-foreground">
                                {group.title}
                            </span>
                        )}
                        <div className="flex flex-wrap gap-1">
                            {group.items.slice(0, 8).map(pick => (
                                <button
                                    key={pick}
                                    type="button"
                                    title={pick}
                                    onClick={() => choose(pick, 'option')}
                                    className="max-w-full truncate rounded-full border border-border px-1.5 py-0.5 text-[11px] hover:border-[#3786c2]/50 hover:bg-accent"
                                >
                                    {pick}
                                </button>
                            ))}
                        </div>
                    </div>
                ))}
                <form onSubmit={submit} className="flex items-center gap-1">
                    <input
                        value={draft}
                        onChange={e => setDraft(e.target.value)}
                        placeholder={`Type a ${label.toLowerCase()}`}
                        aria-label={label}
                        className="h-6 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    />
                    <Button type="submit" size="xs" disabled={!draft.trim()}>
                        Set
                    </Button>
                </form>
                <div className="mt-2 flex items-center justify-between gap-1">
                    <Button
                        variant="link"
                        size="xs"
                        className="h-auto px-0 text-[11px]"
                        onClick={() => {
                            setOpen(false);
                            onAsk();
                        }}
                    >
                        <SparklesIcon />
                        Ask the assistant
                    </Button>
                    {hasValue && (
                        <Button
                            variant="ghost"
                            size="xs"
                            className="h-auto px-1 text-[11px]"
                            onClick={() => choose(null, 'cleared')}
                        >
                            <XIcon />
                            Clear
                        </Button>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
};
