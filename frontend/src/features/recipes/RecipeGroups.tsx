import { useEffect, useState } from 'react';
import { Modal, type SelectOption } from '../../design-system/components';
import { CategoriesPanel } from '../catalog-settings/categories/CategoriesPanel';
import type { NamedListConfig } from '../catalog-settings/categories/named-list';
import { createRecipeGroup, listRecipeGroups, updateRecipeGroup } from './api';
import { describeRecipeError } from './messages';
import type { RecipeGroup, RecipeGroupRef } from './types';

/**
 * Mahir 5.2 recipe groups (docs/engineering/mahir-5.2-recipe-tools-contract.md
 * 1.1, 4): the branch's list (Biryani, Pizza, BBQ) on the same panel and
 * dialog as the item categories; created, renamed, switched off / on, never
 * deleted. `recipe.manage` edits, `recipe.view` sees.
 */
export const RECIPE_GROUP_LIST: NamedListConfig<RecipeGroup> = {
  screenId: 'recipe-groups',
  noun: ['recipe group', 'recipe groups'],
  description: 'Groups for the recipes of this branch (menu and batch). Names are unique; a group is never deleted, only made inactive.',
  emptyMessage: 'Add groups to sort your recipes, for example Biryani or Pizza.',
  countLabel: 'Recipes',
  countOf: row => row.recipe_count,
  nameExample: 'Biryani',
  inactiveHint: 'Groups are never deleted. An inactive group keeps its recipes but cannot be given to another recipe.',
  duplicateCode: 'DUPLICATE_RECIPE_GROUP_NAME',
  notFoundCode: 'RECIPE_GROUP_NOT_FOUND',
  list: () => listRecipeGroups(),
  create: createRecipeGroup,
  update: updateRecipeGroup,
};

/** The "Groups" dialog of the recipe lists. */
export function RecipeGroupsDialog({ canManage, onClose }: { canManage: boolean; onClose: () => void }) {
  return (
    <Modal open size="medium" title="Recipe groups" onClose={onClose}>
      <CategoriesPanel config={RECIPE_GROUP_LIST} canManage={canManage} embedded />
    </Modal>
  );
}

export type GroupsState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; groups: RecipeGroup[] };

/** The branch's recipe groups, read again when `token` changes; not read while `enabled` is false. */
export function useRecipeGroups(token = 0, enabled = true): GroupsState {
  const [state, setState] = useState<GroupsState>({ status: 'loading' });
  useEffect(() => {
    if (!enabled) return undefined;
    let ignore = false;
    listRecipeGroups().then(
      groups => {
        if (!ignore) setState({ status: 'live', groups });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeRecipeError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [token, enabled]);
  return state;
}

/** "Biryani (off)" for a switched-off group. */
export function groupLabel(group: RecipeGroupRef): string {
  return group.active ? group.name : `${group.name} (off)`;
}

export const NO_GROUP = 'none';
const OFF_HEADING: SelectOption = { value: '__off__', label: '— Switched off —', disabled: true };

/** List filter: All · active groups · No group · (Switched off) off groups. Values: '' = all, 'none', a group id. */
export function groupFilterOptions(groups: RecipeGroup[]): SelectOption[] {
  const off = groups.filter(group => !group.active);
  return [
    { value: '', label: 'All groups' },
    ...groups.filter(group => group.active).map(group => ({ value: group.id, label: group.name })),
    { value: NO_GROUP, label: 'No group' },
    ...(off.length > 0 ? [OFF_HEADING, ...off.map(group => ({ value: group.id, label: groupLabel(group) }))] : []),
  ];
}

/** Editor select: No group · active groups · the current one when it is switched off. Values: '' = none, a group id. */
export function groupChoiceOptions(groups: RecipeGroup[], current: RecipeGroupRef | null): SelectOption[] {
  const active = groups.filter(group => group.active);
  const keepCurrent = current && !active.some(group => group.id === current.id);
  return [
    { value: '', label: 'No group' },
    ...active.map(group => ({ value: group.id, label: group.name })),
    ...(keepCurrent ? [{ value: current.id, label: groupLabel(current) }] : []),
  ];
}
