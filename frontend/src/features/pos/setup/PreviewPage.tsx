import { Badge, EmptyState, ErrorState, LoadingState, PageIntro } from '../../../design-system/components';
import { describePosError } from '../messages';
import { useSellingMenu } from '../menu-cache';
import { formatMoney } from '../money';
import type { SellingAddonGroup, SellingItem, SellingMenu } from '../types';
import { PosSetupScreen, UrduText } from './shared';

/**
 * Selling-menu preview (`/pos-setup/preview`, docs/engineering/pos-1-contract.md
 * 8.2): `GET /api/pos/menu` through the menu cache, read-only, exactly what
 * the POS will offer. It updates live (6.3) and shows the menu version.
 */
export function PosPreviewPage() {
  return (
    <PosSetupScreen permissions={['menu.view']} title="the menu preview">
      <PreviewScreen />
    </PosSetupScreen>
  );
}

function PreviewScreen() {
  const { state, retry } = useSellingMenu();
  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading the selling menu…" />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the selling menu" message={describePosError(state.error)} onRetry={retry} />;
  else body = <MenuView menu={state.menu} />;
  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Preview"
        description={
          <>
            Exactly what the POS will offer: only active and available records.
            {state.status === 'live' ? (
              <span className="ml-2 font-semibold text-ink" data-testid="menu-version">
                Menu version {state.menu.menu_version}
              </span>
            ) : null}
          </>
        }
      />
      {body}
    </div>
  );
}

function MenuView({ menu }: { menu: SellingMenu }) {
  const departments = new Map(menu.departments.map(department => [department.id, department.name]));
  const groups = new Map(menu.addon_groups.map(group => [group.id, group]));
  if (menu.categories.length === 0) {
    return (
      <EmptyState
        title="Nothing is offered on the POS yet"
        message="Add a department, a category and an item with a price; switched-off records are not shown here."
      />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="Departments" className="flex flex-wrap gap-2">
        {menu.departments.map(department => (
          <Badge key={department.id} tone="info">
            {department.name}
          </Badge>
        ))}
      </section>
      {menu.categories.map(category => (
        <section key={category.id} aria-label={category.name} className="rounded-card border border-line bg-canvas p-4 shadow-card">
          <h3 className="text-[15px] font-bold text-ink">{category.name}</h3>
          <UrduText>{category.name_ur}</UrduText>
          <ul className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {category.items.map(item => (
              <PreviewItem key={item.id} item={item} departments={departments} groups={groups} />
            ))}
          </ul>
        </section>
      ))}
      {menu.addon_groups.length > 0 ? (
        <section aria-label="Add-on groups" className="rounded-card border border-line bg-canvas p-4 shadow-card">
          <h3 className="text-[15px] font-bold text-ink">Add-on groups</h3>
          <ul className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {menu.addon_groups.map(group => (
              <li key={group.id} className="rounded-control border border-line p-3">
                <p className="font-semibold text-ink">{group.name}</p>
                <UrduText>{group.name_ur}</UrduText>
                <ul className="mt-1 text-[13px]">
                  {group.addons.map(addon => (
                    <li key={addon.id} className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        {addon.name}
                        <UrduText>{addon.name_ur}</UrduText>
                      </span>
                      <span className="shrink-0 tabular-nums">{formatMoney(addon.price)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function PreviewItem({
  item,
  departments,
  groups,
}: {
  item: SellingItem;
  departments: Map<string, string>;
  groups: Map<string, SellingAddonGroup>;
}) {
  const addonNames = item.addon_group_ids.map(id => groups.get(id)?.name).filter((name): name is string => Boolean(name));
  return (
    <li data-testid={`preview-item-${item.id}`} className="flex flex-col gap-1.5 rounded-control border border-line p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-ink">
            {item.name}
            {item.kind === 'DEAL' ? <Badge className="ml-2">Deal</Badge> : null}
          </p>
          <UrduText>{item.name_ur}</UrduText>
        </div>
        {item.department_id ? <span className="text-[12px] text-ink-muted">{departments.get(item.department_id) ?? ''}</span> : null}
      </div>
      <ul className="text-[13px]">
        {item.sizes.map(size => (
          <li key={size.id} data-testid={`preview-size-${size.id}`} className="flex items-start justify-between gap-2">
            {/* Urdu under the English name (8.3). */}
            <span className="min-w-0">
              {size.name}
              <UrduText>{size.name_ur}</UrduText>
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{formatMoney(size.price)}</span>
          </li>
        ))}
      </ul>
      {addonNames.length > 0 ? <p className="text-[12px] text-ink-secondary">Add-ons: {addonNames.join(', ')}</p> : null}
      {item.deal_parts ? (
        <ul aria-label={`Parts of ${item.name}`} className="flex flex-col gap-1 border-t border-line pt-1.5 text-[12.5px]">
          {item.deal_parts.map(part => (
            <li key={part.id}>
              <span className="font-semibold">
                {part.quantity} × {part.label}
              </span>{' '}
              <span className="text-ink-muted">({part.kind === 'FIXED' ? 'fixed' : 'choose one'})</span>
              <UrduText>{part.label_ur}</UrduText>
              {/* R-17: a choice never changes the deal price, so options carry no price. */}
              <span className="block text-ink-secondary">{part.options.map(option => `${option.item_name} — ${option.size_name}`).join(' / ')}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
