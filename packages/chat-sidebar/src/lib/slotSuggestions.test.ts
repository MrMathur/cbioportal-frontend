import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    askedSlotsOf,
    Classification,
    emptySlots,
    Slots,
} from './classification';
import { slotSuggestions } from './slotSuggestions';
import { CATALOG } from './testCatalog';
import { Catalog, StudyContext } from './catalogMatch';

function slots(values: Partial<Record<keyof Slots, string>>): Slots {
    const s = emptySlots();
    for (const [name, value] of Object.entries(values)) {
        s[name as keyof Slots] = {
            status: 'specified',
            value: value!,
            options: [],
            source: 'chat',
        };
    }
    return s;
}

const WITH_PAN_CANCER: Catalog = {
    ...CATALOG,
    studies: [
        ...CATALOG.studies,
        {
            studyId: 'msk_chord_2024',
            name: 'MSK-CHORD (MSK, Nature 2024)',
            cancerTypeId: 'mixed',
            sampleCount: 25040,
        },
    ],
};

test('study suggestions list the cohort studies first, then pan-cancer ones', () => {
    const groups = slotSuggestions(
        'study',
        slots({ cohort: 'Lung Adenocarcinoma' }),
        WITH_PAN_CANCER,
        undefined
    );
    assert.equal(groups[0].title, 'For Lung Adenocarcinoma');
    assert.match(groups[0].items[0], /luad_tcga_pan_can_atlas_2018/);
    assert.ok(groups[0].items.every(i => /luad/.test(i)));
    assert.match(groups[1].items[0], /msk_chord_2024/);
});

test('cohort suggestions start with the chosen study, whole or by type', () => {
    const context: StudyContext = {
        studyIds: ['msk_chord_2024'],
        clinicalAttributes: [],
        molecularProfiles: [],
        cancerTypes: [
            { name: 'Non-Small Cell Lung Cancer', count: 7800 },
            { name: 'Breast Cancer', count: 5300 },
        ],
    };
    const groups = slotSuggestions(
        'cohort',
        slots({ study: 'MSK-CHORD (MSK, Nature 2024) [msk_chord_2024]' }),
        WITH_PAN_CANCER,
        context
    );
    assert.deepEqual(groups[0].items, [
        'whole study',
        'Non-Small Cell Lung Cancer',
        'Breast Cancer',
    ]);
    assert.deepEqual(groups[1].items, ['all cancer types']);
});

test('measures and groups follow the chosen gene', () => {
    const measure = slotSuggestions(
        'measure',
        slots({ entity: 'KRAS' }),
        CATALOG,
        undefined
    );
    assert.equal(measure[0].title, 'For KRAS');
    assert.equal(measure[0].items[0], 'mutation frequency');
    const comparing = slotSuggestions(
        'measure',
        slots({ entity: 'KRAS', groups: 'KRAS mutated vs wild-type' }),
        CATALOG,
        undefined
    );
    assert.equal(comparing[0].items[0], 'overall survival');
    const groups = slotSuggestions(
        'groups',
        slots({ entity: 'TP53' }),
        CATALOG,
        undefined
    );
    assert.equal(groups[0].items[0], 'TP53 mutated vs wild-type');
});

test('every open necessary slot is asked at once, the study included', () => {
    const c = ({
        core_slots: ['cohort', 'entity', 'measure'],
        slots: {
            ...slots({ cohort: 'Lung Adenocarcinoma', entity: 'KRAS' }),
            measure: {
                status: 'ambiguous',
                value: 'outcomes',
                options: [],
                source: 'chat',
            },
        },
    } as unknown) as Classification;
    assert.deepEqual(askedSlotsOf(c), ['measure', 'study']);
    const overview = { ...c, core_slots: [] } as Classification;
    assert.deepEqual(askedSlotsOf(overview), []);
});

test('with only a study set, its cancer type leads the study suggestions', () => {
    const groups = slotSuggestions(
        'study',
        slots({
            study:
                'Lung Adenocarcinoma (TCGA, PanCancer Atlas) [luad_tcga_pan_can_atlas_2018]',
        }),
        WITH_PAN_CANCER,
        undefined
    );
    assert.equal(groups[0].title, 'Other Lung Adenocarcinoma studies');
    assert.match(groups[0].items[0], /luad_broad/);
    assert.match(groups[1].items[0], /msk_chord_2024/);
});
