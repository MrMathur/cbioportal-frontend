import {
    Catalog,
    cohortTypeIds,
    StudyContext,
    studyLabel,
} from './catalogMatch';
import { Slots, SlotName } from './classification';

// The choices a slot's popover offers, in groups: first those that fit what
// the other slots already say (the studies of the chosen cohort, the cancer
// types of the chosen study, measures and groups for the chosen gene), then
// others that may suit the analysis as well. Pure, so it can be tested.

export interface SuggestionGroup {
    // Shown above the group; none for a single plain list.
    title?: string;
    items: string[];
}

const MAX_PER_GROUP = 6;
// cBioPortal's cancer type for studies across cancer types (MSK-IMPACT,
// MSK-CHORD, …).
const PAN_CANCER_TYPE = 'mixed';

const GENE_MEASURES = [
    'mutation frequency',
    'alteration frequency',
    'copy number',
    'mRNA expression',
    'protein expression',
];
const OUTCOME_MEASURES = [
    'overall survival',
    'progression-free survival',
    'disease-free survival',
];
const ATTRIBUTE_MEASURES = ['distribution', 'median', 'count'];
const SCREEN_MEASURES = ['top N', 'mutation frequency', 'alteration frequency'];
export const DEFAULT_MEASURES = [
    'mutation frequency',
    'alteration frequency',
    'copy number',
    'mRNA expression',
    'overall survival',
    'progression-free survival',
    'disease-free survival',
    'TMB',
];

function specified(slots: Slots, name: SlotName): string | undefined {
    const slot = slots[name];
    return slot.status === 'specified' && slot.value
        ? slot.value.trim()
        : undefined;
}

// One cohort type, not "whole study" or "all cancer types".
function namedCohort(slots: Slots): string | undefined {
    const cohort = specified(slots, 'cohort');
    return cohort && !/^(whole study|all cancer types)$/i.test(cohort)
        ? cohort
        : undefined;
}

// A gene or variant ("KRAS", "KRAS G12C", "CDKN2A, CDK4"), not a clinical
// attribute ("age at diagnosis") or "all genes".
function geneOf(entity: string | undefined): string | undefined {
    if (!entity || /^all genes$/i.test(entity)) return undefined;
    const first = entity.split(/[,\s]+/)[0];
    return /^[A-Z0-9][A-Z0-9-]{1,14}$/.test(first) ? first : undefined;
}

function studyIdOf(value: string, catalog: Catalog): string | undefined {
    const id = /\[([^\]]+)\]\s*$/.exec(value)?.[1];
    if (id) return id;
    const wanted = value.toLowerCase();
    return catalog.studies.find(
        s =>
            s.studyId.toLowerCase() === wanted ||
            s.name.toLowerCase() === wanted
    )?.studyId;
}

function bySize<T extends { sampleCount: number }>(list: T[]): T[] {
    return [...list].sort((a, b) => b.sampleCount - a.sampleCount);
}

function groups(...list: (SuggestionGroup | undefined)[]): SuggestionGroup[] {
    const seen = new Set<string>();
    const out: SuggestionGroup[] = [];
    for (const group of list) {
        if (!group) continue;
        const items = group.items
            .filter(item => item && !seen.has(item))
            .slice(0, MAX_PER_GROUP);
        items.forEach(item => seen.add(item));
        if (items.length) out.push({ ...group, items });
    }
    return out;
}

function studySuggestions(
    slots: Slots,
    catalog: Catalog | undefined
): SuggestionGroup[] {
    if (!catalog) return [];
    const panCancer = bySize(
        catalog.studies.filter(s => s.cancerTypeId === PAN_CANCER_TYPE)
    ).map(studyLabel);
    const cohort = namedCohort(slots);
    if (cohort) {
        const ids = cohortTypeIds(catalog, cohort);
        return groups(
            {
                title: `For ${cohort}`,
                items: bySize(
                    catalog.studies.filter(s => ids.has(s.cancerTypeId))
                ).map(studyLabel),
            },
            { title: 'Also covering it, across cancer types', items: panCancer }
        );
    }
    if (/^all cancer types$/i.test(specified(slots, 'cohort') ?? '')) {
        return groups({
            title: 'Across cancer types',
            items: ['all TCGA PanCancer studies', 'whole portal', ...panCancer],
        });
    }
    // No cohort yet: the chosen study's cancer type stands in for it.
    const study = specified(slots, 'study');
    const studyId = study ? studyIdOf(study, catalog) : undefined;
    const typeId = catalog.studies.find(s => s.studyId === studyId)
        ?.cancerTypeId;
    const type = catalog.cancerTypes.find(t => t.id === typeId);
    if (type && typeId !== PAN_CANCER_TYPE) {
        return groups(
            {
                title: `Other ${type.name} studies`,
                items: bySize(
                    catalog.studies.filter(
                        s => s.cancerTypeId === typeId && s.studyId !== studyId
                    )
                ).map(studyLabel),
            },
            { title: 'Across cancer types', items: panCancer }
        );
    }
    return groups({ title: 'Largest studies', items: panCancer });
}

function cohortSuggestions(
    slots: Slots,
    catalog: Catalog | undefined,
    context: StudyContext | undefined
): SuggestionGroup[] {
    const study = specified(slots, 'study');
    const studyId = study && catalog ? studyIdOf(study, catalog) : undefined;
    // The open study's cancer types, when it is the one chosen (or none is).
    const contextTypes =
        context && (!studyId || context.studyIds.includes(studyId))
            ? context.cancerTypes.map(t => t.name)
            : [];
    const ownType =
        studyId && catalog
            ? catalog.cancerTypes.find(
                  t =>
                      t.id ===
                      catalog.studies.find(s => s.studyId === studyId)
                          ?.cancerTypeId
              )?.name
            : undefined;
    if (study) {
        return groups(
            {
                title: 'In this study',
                items: [
                    'whole study',
                    ...contextTypes,
                    ...(ownType && ownType !== 'Mixed Cancer Types'
                        ? [ownType]
                        : []),
                ],
            },
            { title: 'Other', items: ['all cancer types'] }
        );
    }
    return groups(
        { title: 'In the open study', items: contextTypes },
        { title: 'Other', items: ['all cancer types'] }
    );
}

function measureSuggestions(slots: Slots): SuggestionGroup[] {
    const entity = specified(slots, 'entity');
    const gene = geneOf(entity);
    const comparing = Boolean(specified(slots, 'groups'));
    if (entity && /^all genes$/i.test(entity)) {
        return groups(
            { title: 'To screen genes', items: SCREEN_MEASURES },
            { title: 'Other', items: DEFAULT_MEASURES }
        );
    }
    if (gene) {
        return groups(
            comparing
                ? { title: 'To compare the groups', items: OUTCOME_MEASURES }
                : undefined,
            { title: `For ${gene}`, items: GENE_MEASURES },
            { title: 'Outcomes', items: [...OUTCOME_MEASURES, 'TMB'] }
        );
    }
    if (entity) {
        return groups(
            { title: `For ${entity}`, items: ATTRIBUTE_MEASURES },
            { title: 'Other', items: DEFAULT_MEASURES }
        );
    }
    return groups({ items: DEFAULT_MEASURES });
}

function attributeGroups(context: StudyContext | undefined): string[] {
    return (context?.clinicalAttributes ?? [])
        .filter(a => a.datatype === 'STRING')
        .map(a => `by ${a.name}`);
}

function groupSuggestions(
    slots: Slots,
    context: StudyContext | undefined
): SuggestionGroup[] {
    const gene = geneOf(specified(slots, 'entity'));
    return groups(
        gene
            ? {
                  title: `By ${gene} status`,
                  items: [
                      `${gene} mutated vs wild-type`,
                      `${gene} altered vs unaltered`,
                      `${gene} amplified vs not amplified`,
                  ],
              }
            : undefined,
        { title: 'By a clinical attribute', items: attributeGroups(context) }
    );
}

function filterSuggestions(
    context: StudyContext | undefined
): SuggestionGroup[] {
    const ids = new Set((context?.clinicalAttributes ?? []).map(a => a.id));
    const items = [
        ...(ids.has('SEX') ? ['sex: female', 'sex: male'] : []),
        ...(ids.has('SAMPLE_TYPE')
            ? ['sample type: primary', 'sample type: metastasis']
            : []),
    ];
    return groups({ title: 'In the open study', items });
}

function entitySuggestions(slots: Slots): SuggestionGroup[] {
    const measure = specified(slots, 'measure') ?? '';
    return /top|most|frequen|landscape/i.test(measure)
        ? groups({ items: ['all genes'] })
        : [];
}

export function slotSuggestions(
    name: SlotName,
    slots: Slots,
    catalog: Catalog | undefined,
    context: StudyContext | undefined
): SuggestionGroup[] {
    switch (name) {
        case 'study':
            return studySuggestions(slots, catalog);
        case 'cohort':
            return cohortSuggestions(slots, catalog, context);
        case 'measure':
            return measureSuggestions(slots);
        case 'groups':
            return groupSuggestions(slots, context);
        case 'filter':
            return filterSuggestions(context);
        case 'entity':
            return entitySuggestions(slots);
    }
}
