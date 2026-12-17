import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronsUpDown,
  TrendingDown,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { trackEvent } from "../../lib/analytics";
import { deltaTone } from "../../lib/chart-config";
import { formatBps, toBasisPoints } from "../../lib/dashboard-analytics";
import type { Category, RateRow } from "../../lib/rates-data";
import {
  formatAdvertisedRate,
  formatRate,
  hasValue,
  isBigFiveBank,
  lowestKeys,
  sortRows,
} from "../../lib/rates-stats";
import type { SortKey, SortState } from "../../lib/rates-stats";
import { cn } from "../../lib/utils";
import { DashboardCard } from "./chart-primitives";

function SortIcon({
  columnKey,
  sort,
}: {
  columnKey: SortKey;
  sort: SortState;
}) {
  if (sort.key !== columnKey) {
    return <ChevronsUpDown aria-hidden="true" size={13} />;
  }
  return sort.direction === "asc" ? (
    <ArrowUp aria-hidden="true" size={13} />
  ) : (
    <ArrowDown aria-hidden="true" size={13} />
  );
}

function ariaSortValue(
  columnKey: SortKey,
  sort: SortState
): "ascending" | "descending" | undefined {
  if (sort.key !== columnKey) {
    return undefined;
  }
  return sort.direction === "asc" ? "ascending" : "descending";
}

function SortableHeader({
  label,
  columnKey,
  sort,
  numeric = false,
  onSort,
}: {
  label: string;
  columnKey: SortKey;
  sort: SortState;
  numeric?: boolean;
  onSort: (key: SortKey) => void;
}) {
  return (
    <th
      aria-sort={ariaSortValue(columnKey, sort)}
      className={cn(numeric && "is-numeric")}
      scope="col"
    >
      <button onClick={() => onSort(columnKey)} type="button">
        <span>{label}</span>
        <SortIcon columnKey={columnKey} sort={sort} />
      </button>
    </th>
  );
}

export function LenderBreakdownTable({
  category,
  rows,
  total,
  marketMedian,
  selectedProviderName,
  onClearProvider,
  onResetFilters,
}: {
  category: Category;
  rows: readonly RateRow[];
  total: number;
  marketMedian: number | null;
  selectedProviderName: string | null;
  onClearProvider: () => void;
  onResetFilters: () => void;
}) {
  const [sort, setSort] = useState<SortState>({
    key: "rate",
    direction: "asc",
  });

  const sorted = useMemo(() => sortRows(rows, sort), [rows, sort]);
  const bestKeys = useMemo(
    () =>
      lowestKeys(
        rows,
        (row) => row.rate,
        category === "credit-card" ? () => "all" : (row) => row.group
      ),
    [category, rows]
  );

  function toggleSort(key: SortKey) {
    const nextDirection =
      sort.key === key && sort.direction === "asc" ? "desc" : "asc";
    trackEvent("analysis_table_sort", {
      category,
      column: key,
      direction: nextDirection,
    });
    setSort({
      key,
      direction: nextDirection,
    });
  }

  return (
    <DashboardCard
      description="Synchronized with every filter and chart selection above. Click column headers to sort."
      headerAction={
        <div className="dash-table-actions">
          {selectedProviderName && (
            <button
              className="dash-active-chip"
              onClick={() => {
                trackEvent("analysis_table_clear_provider", {
                  category,
                  provider: selectedProviderName,
                });
                onClearProvider();
              }}
              type="button"
            >
              <span>Lender: {selectedProviderName}</span>
              <X aria-hidden="true" size={13} />
            </button>
          )}
          <span aria-live="polite" className="dash-table-count dash-tabular">
            {rows.length} of {total} offers
          </span>
        </div>
      }
      title="Lender & product breakdown"
    >
      {sorted.length === 0 ? (
        <div className="dash-table-empty">
          <p>No offers match your current filters.</p>
          <button
            className="dash-secondary-btn"
            onClick={() => {
              trackEvent("analysis_filter_reset", {
                category,
                source: "table_empty",
              });
              onResetFilters();
            }}
            type="button"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="dash-table-wrap">
          <table className="dash-table">
            <thead>
              <tr>
                <SortableHeader
                  columnKey="provider"
                  label={category === "credit-card" ? "Issuer" : "Lender"}
                  onSort={toggleSort}
                  sort={sort}
                />
                <SortableHeader
                  columnKey="product"
                  label={category === "credit-card" ? "Card" : "Product"}
                  onSort={toggleSort}
                  sort={sort}
                />
                {category === "mortgage" && (
                  <SortableHeader
                    columnKey="term"
                    label="Term"
                    onSort={toggleSort}
                    sort={sort}
                  />
                )}
                {(category === "personal-loan" || category === "car-loan") && (
                  <SortableHeader
                    columnKey="plan"
                    label="Plan"
                    onSort={toggleSort}
                    sort={sort}
                  />
                )}
                <SortableHeader
                  columnKey="rate"
                  label={category === "credit-card" ? "Purchase rate" : "Rate"}
                  numeric
                  onSort={toggleSort}
                  sort={sort}
                />
                <th className="is-numeric" scope="col">
                  vs. Median
                </th>
                {category === "credit-card" && (
                  <>
                    <SortableHeader
                      columnKey="balanceTransferRate"
                      label="Balance transfer"
                      numeric
                      onSort={toggleSort}
                      sort={sort}
                    />
                    <SortableHeader
                      columnKey="interestFreeDays"
                      label="Interest-free"
                      numeric
                      onSort={toggleSort}
                      sort={sort}
                    />
                    <SortableHeader
                      columnKey="fee"
                      label="Annual fee"
                      numeric
                      onSort={toggleSort}
                      sort={sort}
                    />
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => {
                const isBest = bestKeys.has(row.key);
                const spreadBps =
                  hasValue(row.rate) && marketMedian !== null
                    ? toBasisPoints(row.rate - marketMedian)
                    : null;
                return (
                  <tr key={row.key}>
                    <td>
                      <div className="dash-provider-cell">
                        {row.sourceUrl ? (
                          <a
                            className="dash-provider-link"
                            href={row.sourceUrl}
                            onClick={() =>
                              trackEvent("analysis_table_provider_link_click", {
                                category,
                                provider_id: row.providerId,
                                provider: row.provider,
                              })
                            }
                            rel="noreferrer"
                            target="_blank"
                          >
                            {row.provider}
                            <ArrowUpRight aria-hidden="true" size={12} />
                            <span className="sr-only">
                              {" "}
                              (opens in a new tab)
                            </span>
                          </a>
                        ) : (
                          <span>{row.provider}</span>
                        )}
                        {isBigFiveBank(row.providerId) && (
                          <span className="dash-big5-tag">Big 5</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span className="dash-product-name">{row.product}</span>
                      {row.condition && (
                        <span className="dash-cell-sub">{row.condition}</span>
                      )}
                    </td>
                    {category === "mortgage" && <td>{row.term || "—"}</td>}
                    {(category === "personal-loan" ||
                      category === "car-loan") && <td>{row.plan ?? "—"}</td>}
                    <td className="is-numeric dash-tabular">
                      <span className="dash-rate-cell">
                        {isBest && (
                          <span className="dash-best-badge">
                            <TrendingDown aria-hidden="true" size={11} />
                            Lowest
                          </span>
                        )}
                        <strong>{formatAdvertisedRate(row)}</strong>
                      </span>
                    </td>
                    <td className="is-numeric dash-tabular">
                      {spreadBps === null ? (
                        <span className="dash-missing">—</span>
                      ) : (
                        <span
                          className={cn(
                            "dash-spread-pill",
                            deltaTone(spreadBps)
                          )}
                        >
                          {formatBps(spreadBps)}
                        </span>
                      )}
                    </td>
                    {category === "credit-card" && (
                      <>
                        <td className="is-numeric dash-tabular">
                          {hasValue(row.balanceTransferRate) ? (
                            <>
                              {formatRate(row.balanceTransferRate)}
                              {row.balanceTransferPeriod && (
                                <span className="dash-cell-sub">
                                  {row.balanceTransferPeriod}
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="dash-missing">—</span>
                          )}
                        </td>
                        <td className="is-numeric dash-tabular">
                          {hasValue(row.interestFreeDays) ? (
                            `${row.interestFreeDays} days`
                          ) : (
                            <span className="dash-missing">—</span>
                          )}
                        </td>
                        <td className="is-numeric dash-tabular">
                          {hasValue(row.fee) ? (
                            `$${row.fee}`
                          ) : (
                            <span className="dash-missing">—</span>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </DashboardCard>
  );
}
