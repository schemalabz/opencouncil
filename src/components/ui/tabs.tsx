"use client";

import { cn } from "@/lib/utils";
// `usePathname` must come from the i18n helpers, not from `next/navigation`:
// it returns the path without the locale prefix, which is what `Link` expects.
// `next/navigation` keeps the prefix, and `Link` then adds a second one
// (`/lat/lat/...`), which is a 404 on every locale but the default one.
import { Link, usePathname } from "@/i18n/routing";
import { useSearchParams } from "next/navigation";
import * as React from "react";

interface Context {
  defaultValue: string;
  hrefFor: ((value: string) => string) | null;
  onSelect: ((value: string) => void) | null;
  selected: string;
}
const TabsContext = React.createContext<Context>(null as any);

export function Tabs(props: {
  children: React.ReactNode;
  className?: string;
  /**
   * The default tab
   */
  defaultValue: string;
  /**
   * Which search param to use (URL mode only)
   * @default "tab"
   */
  searchParam?: string;
  /**
   * When true, tab state is managed in-memory instead of via URL search params.
   * Use this for tabs inside dialogs or other contexts where URL changes are undesirable.
   */
  local?: boolean;
  /**
   * The selected tab (local mode only), for a parent that also opens a tab
   * itself. The parent then holds the state and follows `onValueChange`.
   */
  value?: string;
  /**
   * Called when the user selects a different tab.
   */
  onValueChange?: (value: string) => void;
  /**
   * The tabs that exist (URL mode only). A search param naming any other
   * value selects the default tab instead of none: a stale bookmark or a
   * renamed tab must not leave the page with no content.
   */
  values?: readonly string[];
}) {
  const { children, className, searchParam = "tab", local, value: controlled, onValueChange, values, ...other } = props;

  // Local (in-memory) state
  const [localSelected, setLocalSelected] = React.useState(props.defaultValue);

  // URL-based state
  const searchParams = useSearchParams()!;
  const pathname = usePathname();

  const requested = searchParams.get(searchParam);
  const selected = local
    ? controlled ?? localSelected
    : requested && (!values || values.includes(requested))
      ? requested
      : props.defaultValue;

  const buildHref = React.useCallback(
    (value: string) => {
      const params = new URLSearchParams(searchParams);
      if (value === props.defaultValue) {
        params.delete(searchParam);
      } else {
        params.set(searchParam, value);
      }

      const asString = params.toString();

      return pathname + (asString ? "?" + asString : "");
    },
    [searchParams, searchParam, pathname, props.defaultValue],
  );

  const hrefFor: Context["hrefFor"] = local ? null : buildHref;
  const onSelect: Context["onSelect"] = local
    ? (value) => {
      setLocalSelected(value);
      onValueChange?.(value);
    }
    : null;

  return (
    <TabsContext.Provider value={{ ...other, hrefFor, onSelect, selected }}>
      <div className={className}>{children}</div>
    </TabsContext.Provider>
  );
}

const useContext = () => {
  const context = React.useContext(TabsContext);
  if (!context) {
    throw new Error(
      "Tabs compound components cannot be rendered outside the Tabs component",
    );
  }

  return context;
};

/**
 * The selected tab, for content inside `Tabs` that depends on it but is not a
 * tab's panel. It resolves an unknown or missing value to the default tab, as
 * the panels do.
 */
export function useSelectedTab(): string {
  return useContext().selected;
}

export function TabsList(props: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      {...props}
      className={cn(
        "flex h-10 items-center justify-start rounded-md bg-muted p-1 text-muted-foreground overflow-x-auto scrollbar-none",
        props.className,
      )}
    />
  );
}

const triggerClassName =
  "inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium ring-offset-background transition-all focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs";

export const TabsTrigger = (props: {
  children: React.ReactNode;
  className?: string;
  value: string;
  style?: React.CSSProperties;
  disabled?: boolean;
  /** The button of the tab (local mode only), for a parent that moves the focus to it. */
  buttonRef?: React.Ref<HTMLButtonElement>;
}) => {
  const context = useContext();
  const isActive = context.selected === props.value;
  const ref = React.useRef<HTMLAnchorElement & HTMLSpanElement>(null);

  React.useEffect(() => {
    if (isActive && ref.current) {
      ref.current.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
    }
  }, [isActive]);

  const sharedClassName = cn(
    "inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium ring-offset-background transition-all focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs",
    props.disabled && "pointer-events-none opacity-50 cursor-not-allowed",
    props.className,
  );

  if (context.onSelect) {
    return (
      <button
        ref={props.buttonRef}
        type="button"
        className={cn(triggerClassName, props.className, props.disabled && "pointer-events-none opacity-50 cursor-not-allowed")}
        data-state={isActive ? "active" : "inactive"}
        aria-current={isActive ? "true" : undefined}
        disabled={props.disabled}
        onClick={() => !props.disabled && context.onSelect!(props.value)}
      >
        {props.children}
      </button>
    );
  }

  if (props.disabled) {
    return (
      <span
        ref={ref}
        className={sharedClassName}
        data-state={isActive ? "active" : "inactive"}
        style={props.style}
      >
        {props.children}
      </span>
    );
  }

  return (
    <Link
      ref={ref}
      className={sharedClassName}
      data-state={isActive ? "active" : "inactive"}
      href={context.hrefFor?.(props.value) || "#"}
      scroll={false}
      shallow={true}
      style={props.style}
    >
      {props.children}
    </Link>
  );
};

export function TabsContent(props: {
  children: React.ReactNode;
  className?: string;
  value: string;
}) {
  const context = useContext();

  if (context.selected !== props.value) {
    return null;
  }

  return (
    <div
      {...props}
      className={cn(
        "mt-2 ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        props.className,
      )}
    />
  );
}
