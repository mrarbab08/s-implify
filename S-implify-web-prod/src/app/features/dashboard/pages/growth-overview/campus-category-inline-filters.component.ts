import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { Subscription, forkJoin } from 'rxjs';
import { distinctUntilChanged, filter, map, take } from 'rxjs/operators';

import { EMPTY_GROWTH_FILTERS } from '../../../../core/models/simplify-api.model';
import type { Campus, GrowthFilters } from '../../../../core/models/simplify-api.model';
import { AuthService } from '../../../../core/services/auth.service';
import { DistrictContextService } from '../../../../core/services/district-context.service';
import { TeachersService } from '../../../../core/services/teachers.service';

/**
 * Campus Category (/dashboard/campus-category/:id) INLINE Filters panel.
 *
 * Same controls, order, role scoping, local draft, and DistrictContextService
 * growth-filter state as the Campus Category "Search Filters" popup — but in
 * normal page flow (no modal, no dimmed backdrop, no scroll lock). Shares the
 * same filter service; the only local copy is the unapplied draft, exactly like
 * the old popup, applied on Search.
 */
@Component({
    selector: 'app-campus-category-inline-filters',
    templateUrl: './campus-category-inline-filters.component.html',
    styleUrl: './campus-category-inline-filters.component.css',
    standalone: true,
    imports: [CommonModule, FormsModule, NgSelectModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CampusCategoryInlineFiltersComponent implements OnInit, OnDestroy {
    /** Inline panel open state; "+ Add filter" toggles it, X closes it. */
    open = false;

    /** District Overview-only layout: no role-fixed district context; one symmetric 3-column grid. */
    @Input() districtOverviewMode = false;

    contextToolbarLoading = true;

    /** Same working copy as the old popup; only pushed to the service on Search. */
    filtersDraft: GrowthFilters = { ...EMPTY_GROWTH_FILTERS, grades: [], subjects: [] };

    /** Selected campus (null = whole district). */
    campusDraft: number | null = null;

    comparisonMode = false;
    campusADraft: number | null = null;
    campusBDraft: number | null = null;
    comparisonError: string | null = null;

    gradeOptions: { value: string; label: string }[] = [];
    subjectOptions: { value: string; label: string }[] = [];

    readonly emergentBilingualOptions = [
        { value: 'First Year of Monitoring', label: 'First Year of Monitoring' },
        { value: 'Second Year of Monitoring', label: 'Second Year of Monitoring' },
        { value: 'Currently Emergent Bilingual', label: 'Currently Emergent Bilingual' },
        { value: 'Other Non-Emergent Bilingual Student', label: 'Other Non-Emergent Bilingual Student' },
    ];

    readonly ethnicityOptions = [
        { value: 'Asian', label: 'Asian' },
        { value: 'American Indian/Alaskan Native', label: 'American Indian/Alaskan Native' },
        { value: 'Hispanic', label: 'Hispanic' },
        { value: 'Two or More Races', label: 'Two or More Races' },
        { value: 'Black/African American', label: 'Black/African American' },
        { value: 'Native Hawaiian/Pacific Islander', label: 'Native Hawaiian/Pacific Islander' },
        { value: 'White', label: 'White' },
    ];

    readonly testLanguageOptions = [
        { value: 'ENGLISH', label: 'English' },
        { value: 'SPANISH', label: 'Spanish' },
    ];

    readonly tristateBoolOptions: { value: boolean | null; label: string }[] = [
        { value: true, label: 'Yes' },
        { value: false, label: 'No' },
    ];

    private contextSub?: Subscription;
    private panelRequestSub?: Subscription;
    private teacherProfileLoading = false;
    private teacherGrade: string | null = null;
    private teacherSubject: string | null = null;
    private loadedTeacherProfileFor: number | null = null;

    constructor(
        readonly districtContext: DistrictContextService,
        readonly auth: AuthService,
        private teachersService: TeachersService,
        private cdr: ChangeDetectorRef,
    ) {}

    ngOnInit(): void {
        this.contextSub = this.districtContext.growthFilters$.subscribe((f) => {
            if (!this.open) {
                this.syncFiltersDraft(f);
            }
            this.cdr.markForCheck();
        });
        this.contextSub.add(
            this.districtContext.selection$
                .pipe(map((s) => s.districtId ?? null), distinctUntilChanged())
                .subscribe(() => this.loadFilterReferenceData()),
        );
        /** Campus Profile + Add filter / floating filter trigger: toggle THIS inline panel, never the modal. */
        this.panelRequestSub = this.districtContext.filterPanelRequest$.subscribe(() => {
            this.toggleOpen();
        });
        this.loadFilterReferenceData();
    }

    ngOnDestroy(): void {
        this.contextSub?.unsubscribe();
        this.panelRequestSub?.unsubscribe();
    }

    /** Campus for comparison pickers / scoping. */
    get campusOptions(): Campus[] {
        return this.districtContext.filterCampusesForActiveRole(this.districtContext.campuses);
    }

    get canCompareCampuses(): boolean {
        return this.auth.isFullDistrictRole();
    }

    get isCampusFixedForRole(): boolean {
        return this.auth.isCampusScopedRole();
    }

    get isTeacherFixedGradeSubject(): boolean {
        return this.auth.isTeacherRole();
    }

    get scopedCampus(): Campus | undefined {
        return this.districtContext.findCampusById(this.auth.scopedCampusId());
    }

    get scopedCampusLabel(): string {
        const campus = this.scopedCampus;
        if (campus) {
            return campus.campusName?.trim() || campus.campusCode;
        }
        return this.isCampusFixedForRole ? 'Your campus' : 'All Campuses (District)';
    }

    get teacherGradeLabel(): string {
        return this.teacherGrade ?? (this.teacherProfileLoading ? 'Loading…' : '—');
    }

    get teacherSubjectLabel(): string {
        return this.teacherSubject ?? (this.teacherProfileLoading ? 'Loading…' : '—');
    }

    toggleOpen(): void {
        if (this.open) {
            this.close();
            return;
        }
        this.open = true;
        this.syncFiltersDraft(this.districtContext.growthFilters);
        this.campusDraft = this.filtersDraft.campusId ?? null;
        this.applyRoleScopeToDraft();
        this.loadTeacherProfile();
        this.refreshFilterOptions();
        this.cdr.markForCheck();
    }

    close(): void {
        this.open = false;
        this.comparisonMode = false;
        this.comparisonError = null;
        this.cdr.markForCheck();
    }

    openCampusComparison(): void {
        if (!this.canCompareCampuses) {
            return;
        }
        this.open = true;
        this.comparisonMode = true;
        this.comparisonError = null;
        this.syncFiltersDraft(this.districtContext.growthFilters);
        this.campusDraft = this.filtersDraft.campusId ?? null;
        this.applyRoleScopeToDraft();
        this.loadTeacherProfile();
        const current = this.districtContext.campusComparison;
        this.campusADraft = current?.[0] ?? null;
        this.campusBDraft = current?.[1] ?? null;
        this.refreshFilterOptions();
        this.cdr.markForCheck();
    }

    /** Push local draft to the SAME service the old popup used; dashboard re-fetches. */
    applyFilters(): void {
        if (this.comparisonMode && this.canCompareCampuses) {
            this.applyCampusComparison();
            return;
        }
        const teacherScope = this.isTeacherFixedGradeSubject;
        this.districtContext.setGrowthFilters({
            ...this.filtersDraft,
            /** On campus-category there is no campus route; picked campus scopes in place. */
            campusId: this.isCampusFixedForRole ? null : this.campusDraft,
            grades: teacherScope ? [] : [...this.filtersDraft.grades],
            subjects: teacherScope ? [] : [...this.filtersDraft.subjects],
        });
        this.close();
    }

    private applyCampusComparison(): void {
        if (this.campusADraft == null || this.campusBDraft == null) {
            this.comparisonError = 'Pick two campuses to compare.';
            this.cdr.markForCheck();
            return;
        }
        if (this.campusADraft === this.campusBDraft) {
            this.comparisonError = 'Choose two different campuses.';
            this.cdr.markForCheck();
            return;
        }
        this.comparisonError = null;
        this.districtContext.setGrowthFilters({
            ...this.filtersDraft,
            campusId: null,
            grades: [...this.filtersDraft.grades],
            subjects: [...this.filtersDraft.subjects],
        });
        this.districtContext.setCampusComparison([this.campusADraft, this.campusBDraft]);
        this.close();
    }

    resetFilters(): void {
        this.syncFiltersDraft(EMPTY_GROWTH_FILTERS);
        this.campusDraft = null;
        this.campusADraft = null;
        this.campusBDraft = null;
        this.comparisonError = null;
        this.districtContext.resetGrowthFilters();
        this.applyRoleScopeToDraft();
        this.cdr.markForCheck();
    }

    /** ng-select + native select: mouse click commits the value; no Enter required. */
    onGradesChange(value: string[] | null): void {
        this.setArrayInPlace(this.filtersDraft.grades, value ?? []);
    }

    onSubjectsChange(value: string[] | null): void {
        this.setArrayInPlace(this.filtersDraft.subjects, value ?? []);
    }

    private syncFiltersDraft(f: GrowthFilters): void {
        const d = this.filtersDraft;
        d.campusId = f.campusId ?? null;
        d.specialEducation = f.specialEducation ?? null;
        d.economicDisadvantage = f.economicDisadvantage ?? null;
        d.emergentBilingual = f.emergentBilingual ?? null;
        d.ethnicity = f.ethnicity ?? null;
        d.testLanguage = f.testLanguage ?? null;
        this.setArrayInPlace(d.grades, f.grades ?? []);
        this.setArrayInPlace(d.subjects, f.subjects ?? []);
    }

    private setArrayInPlace(target: string[], source: readonly string[]): void {
        target.splice(0, target.length, ...source.map((x) => String(x)));
    }

    private applyRoleScopeToDraft(): void {
        if (!this.isCampusFixedForRole) {
            return;
        }
        this.campusDraft = this.auth.scopedCampusId();
        this.filtersDraft.campusId = null;
        if (this.isTeacherFixedGradeSubject) {
            this.filtersDraft.grades.splice(0, this.filtersDraft.grades.length);
            this.filtersDraft.subjects.splice(0, this.filtersDraft.subjects.length);
        }
    }

    private loadFilterReferenceData(): void {
        if (this.districtContext.selection.districtId == null) {
            return;
        }
        forkJoin([
            this.districtContext.ensureGrades(),
            this.districtContext.ensureDistrictFilterData(),
            this.districtContext.ensureDistrictCampuses(),
        ]).subscribe(() => {
            this.refreshFilterOptions();
            this.loadTeacherProfile();
            this.cdr.markForCheck();
        });
        /** Bootstrap readiness mirrors the old popup. */
        if (this.districtContext.bootstrapLoaded) {
            this.contextToolbarLoading = false;
        } else {
            this.contextToolbarLoading = true;
            this.districtContext.bootstrapReady$
                .pipe(filter((ready) => ready), take(1))
                .subscribe(() => {
                    this.contextToolbarLoading = false;
                    this.refreshFilterOptions();
                    this.cdr.markForCheck();
                });
        }
    }

    private refreshFilterOptions(): void {
        this.gradeOptions = this.districtContext.grades.map((g) => ({
            value: g.gradeCode,
            label: g.gradeName || g.gradeCode,
        }));
        this.subjectOptions = this.districtContext.subjects.map((s) => ({
            value: s.subjectCode,
            label: s.subjectName || s.subjectCode,
        }));
    }

    private loadTeacherProfile(): void {
        if (!this.auth.isTeacherRole()) {
            this.teacherGrade = null;
            this.teacherSubject = null;
            this.loadedTeacherProfileFor = null;
            return;
        }
        const scope = this.auth.getActiveRoleScope();
        if (scope?.districtId == null || scope.campusId == null || scope.teacherId == null) {
            return;
        }
        if (this.loadedTeacherProfileFor === scope.teacherId) {
            return;
        }
        const campus = this.districtContext.findCampusById(scope.campusId);
        if (!campus) {
            return;
        }
        this.loadedTeacherProfileFor = scope.teacherId;
        this.teacherProfileLoading = true;
        this.teachersService
            .listTeachersByCampus(scope.districtId, campus.campusCode)
            .pipe(take(1))
            .subscribe({
                next: (rows) => {
                    const teacher = rows.find((row) => Number(row.teacherId) === scope.teacherId);
                    this.teacherGrade = teacher?.grade?.trim() || null;
                    this.teacherSubject = teacher?.subject?.trim() || null;
                    this.teacherProfileLoading = false;
                    this.cdr.markForCheck();
                },
                error: () => {
                    this.loadedTeacherProfileFor = null;
                    this.teacherGrade = null;
                    this.teacherSubject = null;
                    this.teacherProfileLoading = false;
                    this.cdr.markForCheck();
                },
            });
    }
}
