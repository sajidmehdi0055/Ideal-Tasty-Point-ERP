import type { Pool } from 'pg';
import { BrandService } from '../../inventory/application/brand-service.js';
import { ItemService } from '../../inventory/application/item-service.js';
import { PackVariantService } from '../../inventory/application/pack-variant-service.js';
import { RecipeService } from '../../inventory/application/recipe-service.js';
import { StockLocationService } from '../../inventory/application/stock-location-service.js';
import { StockService } from '../../inventory/application/stock-service.js';
import { SupplierService } from '../../inventory/application/supplier-service.js';
import { UomService } from '../../inventory/application/uom-service.js';
import { PgBrandRepository } from '../../inventory/persistence/pg-brand-repository.js';
import { PgItemRepository } from '../../inventory/persistence/pg-item-repository.js';
import { PgPackVariantRepository } from '../../inventory/persistence/pg-pack-variant-repository.js';
import { PgRecipeRepository } from '../../inventory/persistence/pg-recipe-repository.js';
import { PgStockLocationRepository } from '../../inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../inventory/persistence/pg-stock-repository.js';
import { PgSupplierRepository } from '../../inventory/persistence/pg-supplier-repository.js';
import { PgUomRepository } from '../../inventory/persistence/pg-uom-repository.js';
import { PgPosRepository } from '../../pos/persistence/pg-pos-repository.js';
import { ImportService } from '../application/import-service.js';
import { PgImportRepository } from './pg-import-repository.js';

/** The import service outside the HTTP app (demo loader): the same services and repositories, all on one pool. */
export function createImportService(pool: Pool): ImportService {
  return new ImportService(new PgImportRepository(pool), {
    uoms: new UomService(new PgUomRepository(pool)),
    brands: new BrandService(new PgBrandRepository(pool)),
    suppliers: new SupplierService(new PgSupplierRepository(pool)),
    stockLocations: new StockLocationService(new PgStockLocationRepository(pool)),
    items: new ItemService(new PgItemRepository(pool)),
    packVariants: new PackVariantService(new PgPackVariantRepository(pool)),
    stock: new StockService(new PgStockRepository(pool)),
    recipes: new RecipeService(new PgRecipeRepository(pool)),
    menu: new PgPosRepository(pool),
  });
}
