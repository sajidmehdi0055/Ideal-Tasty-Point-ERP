import type { AuthContext } from '../../auth/context.js';
import { requirePermission } from '../../auth/context.js';
import {
  namedListIdSchema, namedListInputSchema, namedListPatchSchema, namedListQuerySchema,
  type NamedListErrors, type NamedListInput, type NamedListPatch, type NamedListQuery,
} from '../domain/branch-named-list.js';

/** A branch named list of the caller's branch (contract 3.1); another branch's entry is not found. */
export interface BranchNamedListRepository<Entry> {
  /** 409 duplicate code (with existing_id) when the branch has the name already (any case). */
  create(input: NamedListInput, auth: AuthContext): Promise<Entry>;
  /** Null when missing or in another branch; the same values write nothing. 409 duplicate code on a taken name. */
  update(id: string, patch: NamedListPatch, auth: AuthContext): Promise<Entry | null>;
  list(query: NamedListQuery, auth: AuthContext): Promise<Entry[]>;
}

/** The permissions and answers of one list. */
export interface NamedListServiceConfig {
  /** e.g. "Item categories" (the loud failure of an app built without the repository). */
  label: string;
  view: string;
  manage: string;
  errors: NamedListErrors;
}

/**
 * Item categories (4.1: item.view / item.edit) and recipe groups (5.2: recipe.view / recipe.manage):
 * list with the view permission, create and edit with the manage permission.
 */
export class BranchNamedListService<Entry> {
  /** `repository` null: an app built without the PostgreSQL repository (unit apps); an allowed call then fails loudly. */
  constructor(private readonly repository: BranchNamedListRepository<Entry> | null, private readonly config: NamedListServiceConfig) {}

  private store(): BranchNamedListRepository<Entry> {
    if (!this.repository) throw new Error(`${this.config.label} are not available in this application`);
    return this.repository;
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, this.config.view);
    const parsed = namedListQuerySchema.parse(query ?? {});
    return this.store().list(parsed, auth);
  }

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, this.config.manage);
    return this.store().create(namedListInputSchema.parse(body), auth);
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, this.config.manage);
    const entryId = namedListIdSchema.parse(id);
    const patch = namedListPatchSchema.parse(body);
    const entry = await this.store().update(entryId, patch, auth);
    if (!entry) throw this.config.errors.notFound();
    return entry;
  }
}
