import type { AuthContext } from '../../auth/context.js';
import type { Brand, BrandInput, BrandPatch } from '../domain/brand.js';

export interface BrandRepository {
  create(input: BrandInput, auth: AuthContext): Promise<Brand>;
  /** 409 BRAND_NAME_LOCKED when input.name differs from the stored name (checked under the row lock, ADR-0016 D-01). */
  update(id: string, input: BrandPatch, auth: AuthContext): Promise<Brand | null>;
  list(): Promise<Brand[]>;
  findActiveByName(name: string): Promise<Brand | null>;
}
