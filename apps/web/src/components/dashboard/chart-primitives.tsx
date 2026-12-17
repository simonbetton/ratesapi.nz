import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly {
    id: T;
    label: string;
    title?: string;
    disabled?: boolean;
  }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div
      aria-label={label}
      className="dash-segmented"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a toggle-button group; <fieldset> adds UA min-inline-size and legend semantics we do not want
      role="group"
    >
      {options.map((option) => (
        <button
          aria-pressed={value === option.id}
          disabled={option.disabled}
          key={option.id}
          onClick={() => onChange(option.id)}
          title={option.title}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function DashboardCard({
  title,
  description,
  headerAction,
  footer,
  className,
  children,
}: {
  title: string;
  description?: string;
  headerAction?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("dash-card", className)}>
      <header className="dash-card-header">
        <div className="dash-card-heading">
          <h3>{title}</h3>
          {description && <p>{description}</p>}
        </div>
        {headerAction && <div className="dash-card-action">{headerAction}</div>}
      </header>
      <div className="dash-card-body">{children}</div>
      {footer && <footer className="dash-card-footer">{footer}</footer>}
    </section>
  );
}

export function ChartEmptyState({ message }: { message: string }) {
  return (
    <output className="dash-chart-empty">
      <p>{message}</p>
    </output>
  );
}

export function ChartLegendPills({
  items,
  activeKeys,
  onToggle,
}: {
  items: readonly {
    key: string;
    label: string;
    color: string;
    value?: string;
  }[];
  activeKeys?: ReadonlySet<string>;
  onToggle?: (key: string) => void;
}) {
  return (
    <div
      aria-label="Chart series legend"
      className="dash-legend"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- toggle legend pills; <fieldset> adds UA min-inline-size and legend semantics we do not want
      role="group"
    >
      {items.map((item) => {
        const active = activeKeys ? activeKeys.has(item.key) : true;
        if (onToggle) {
          return (
            <button
              aria-pressed={active}
              className={cn(
                "dash-legend-pill is-interactive",
                !active && "is-dimmed"
              )}
              key={item.key}
              onClick={() => onToggle(item.key)}
              type="button"
            >
              <span
                aria-hidden="true"
                className="dash-legend-dot"
                style={{ backgroundColor: item.color }}
              />
              <span>{item.label}</span>
              {item.value && (
                <strong className="dash-tabular">{item.value}</strong>
              )}
            </button>
          );
        }
        return (
          <span className="dash-legend-pill" key={item.key}>
            <span
              aria-hidden="true"
              className="dash-legend-dot"
              style={{ backgroundColor: item.color }}
            />
            <span>{item.label}</span>
            {item.value && (
              <strong className="dash-tabular">{item.value}</strong>
            )}
          </span>
        );
      })}
    </div>
  );
}
