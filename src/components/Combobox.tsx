"use client";

import { useState, useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button"
import { ChevronsUpDown, Search, X } from "lucide-react"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList, CommandGroup } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Drawer, DrawerContent, DrawerTitle, DrawerDescription } from "@/components/ui/drawer"
import { cn, relevanceScore } from "@/lib/utils";

type ComboboxGroup<T> = {
    key: string;
    label: string;
    items: T[];
    icon?: React.ComponentType;
}

type ComboboxProps<T> = {
    // Core props
    items: T[];
    value: T | null;
    onChange: (value: T | null) => void;
    placeholder: string;
    searchPlaceholder?: string;
    
    // Item rendering
    getItemLabel: (item: T) => string;
    getItemValue: (item: T) => string;
    ItemComponent?: React.ComponentType<{ item: T }>;
    
    // Groups
    groups?: ComboboxGroup<T>[];
    
    // Custom trigger
    TriggerComponent?: React.ComponentType<{
        item: T | null;
        placeholder: string;
        isOpen: boolean;
        onClear?: () => void;
    }>;
    
    // Optional props
    /** Forwarded to the default trigger, so a `<Label htmlFor>` can target it. */
    id?: string;
    className?: string;
    /** Where the list sits when `className` makes it wider than the trigger. */
    align?: "start" | "center" | "end";
    disabled?: boolean;
    loading?: boolean;
    clearable?: boolean;
    emptyMessage?: string;
    variant?: 'default' | 'minimal';
}

export default function Combobox<T>({ 
    items,
    value,
    onChange,
    placeholder,
    searchPlaceholder,
    getItemLabel,
    getItemValue,
    ItemComponent,
    groups,
    TriggerComponent,
    id,
    className,
    align,
    disabled = false,
    loading = false,
    clearable = false,
    emptyMessage = "No results found.",
    variant = 'default'
}: ComboboxProps<T>) {
    const [open, setOpen] = useState(false);
    const [isMobile, setIsMobile] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");

    // Check if we're on mobile
    useEffect(() => {
        const checkMobile = () => {
            setIsMobile(window.innerWidth < 768);
        };
        
        checkMobile();
        window.addEventListener('resize', checkMobile);
        
        return () => window.removeEventListener('resize', checkMobile);
    }, []);

    // Default item component
    const defaultItemComponent = ({ item }: { item: T }) => (
        <div className="flex items-center">
            <span>{getItemLabel(item)}</span>
        </div>
    );

    // The default trigger's clear control is a sibling of the trigger, never a
    // child: a <button> inside a <button> is invalid DOM nesting, which React
    // rejects when it hydrates a trigger that already holds a value. The label
    // reserves the room the overlaid control takes.
    const showClear = Boolean(value && clearable);

    // Default trigger component
    const DefaultTriggerComponent = ({ item, placeholder }: {
        item: T | null;
        placeholder: string;
    }) => (
        <Button
            id={id}
            variant={variant === 'minimal' ? 'ghost' : 'outline'}
            role="combobox"
            aria-expanded={open}
            className={cn(
                "w-full justify-between",
                variant === 'minimal' ? "h-8 px-2" : "h-10",
                disabled && "opacity-50 cursor-not-allowed"
            )}
            disabled={disabled || loading}
        >
            <span className={cn("truncate", showClear && "pr-7")}>
                {item ? getItemLabel(item) : placeholder}
            </span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
    );

    // Prepare groups with type safety
    const effectiveGroups = useMemo(() => {
        if (!groups) {
            return [{
                key: 'default',
                label: '',
                items: items.filter(item => item != null)
            }];
        }
        // cmdk hides a group whose items the search filtered out, but not one
        // that never had any. Without this, a caller that groups a list it is
        // still fetching shows its headings above the empty message.
        return groups
            .map(group => ({
                ...group,
                items: group.items.filter(item => item != null)
            }))
            .filter(group => group.items.length > 0);
    }, [groups, items]);


    const renderContent = () => (
        <Command
            filter={(value, search, keywords) =>
                relevanceScore(keywords?.length ? `${value} ${keywords.join(" ")}` : value, search)
            }
            className={cn(
                "**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 **:[[cmdk-group]]:px-2 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 **:[[cmdk-input]]:h-12 **:[[cmdk-item]]:px-2 **:[[cmdk-item]]:py-3 [&_[cmdk-item]_svg]:h-5 [&_[cmdk-item]_svg]:w-5",
                // Fill the sheet rather than size to content, so the list keeps
                // every pixel the software keyboard leaves.
                isMobile && "h-auto min-h-0 flex-1",
            )}
        >
            <CommandInput
                placeholder={searchPlaceholder || placeholder}
                // 16px on mobile. Under that, iOS Safari zooms the page in when the
                // field takes focus, and the user cannot zoom back out.
                className={cn("h-12", isMobile && "text-base")}
            />
            {/* max-h-full, not max-h-none: tailwind-merge only drops the list's
                own 300px cap for a value it recognises as a length. */}
            {/* min-h-0, because a flex item in a column defaults to min-height:auto,
                and Safari has resolved that to the content height. The list then
                grows past the sheet, which clips it, and nothing scrolls at all.
                overscroll-contain stops the page from taking over the scroll when
                the list reaches either end. */}
            <CommandList className={cn(isMobile && "max-h-full min-h-0 flex-1 overscroll-contain")}>
                <CommandEmpty>
                    <div className="py-6 text-center">
                        <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-orange-100 text-orange-600 mb-3">
                            <Search className="h-6 w-6" />
                        </div>
                        <p className="text-sm text-gray-500">{emptyMessage}</p>
                    </div>
                </CommandEmpty>

                {effectiveGroups.map((group) => (
                    <CommandGroup key={group.key} heading={group.label}>
                        {group.items.map((item) => {
                            const itemValue = getItemValue(item);
                            if (!itemValue) return null;

                            return (
                                <CommandItem
                                    key={itemValue}
                                    value={itemValue}
                                    keywords={[getItemLabel(item)]}
                                    onSelect={() => {
                                        onChange(item === value ? null : item);
                                        setOpen(false);
                                    }}
                                    className={cn(
                                        "w-full justify-start text-sm h-auto py-2 px-2 rounded-md transition-colors duration-200",
                                        value === item ? "bg-orange-100 text-orange-700" : "hover:bg-accent/50"
                                    )}
                                >
                                    {ItemComponent ? <ItemComponent item={item} /> : defaultItemComponent({ item })}
                                </CommandItem>
                            );
                        })}
                    </CommandGroup>
                ))}
            </CommandList>
        </Command>
    );

    const trigger = (
        <div
            onClick={() => !disabled && !loading && setOpen(true)}
            className={cn("relative", disabled && "pointer-events-none")}
        >
            {TriggerComponent ? (
                <TriggerComponent
                    item={value}
                    placeholder={placeholder}
                    isOpen={open}
                    onClear={clearable ? () => onChange(null) : undefined}
                />
            ) : (
                <DefaultTriggerComponent
                    item={value}
                    placeholder={placeholder}
                />
            )}
            {/* A custom trigger receives `onClear` and places its own control. */}
            {!TriggerComponent && showClear && (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Clear selection"
                    className={cn(
                        "absolute top-1/2 h-6 w-6 -translate-y-1/2 rounded-full",
                        // Clear of the chevron, which sits inside the trigger's
                        // own right padding (px-4 by default, px-2 when minimal).
                        variant === 'minimal' ? "right-7" : "right-9"
                    )}
                    onClick={(e) => {
                        e.stopPropagation();
                        onChange(null);
                    }}
                >
                    <X className="h-3 w-3" />
                </Button>
            )}
        </div>
    );

    if (isMobile) {
        return (
            <>
                {trigger}
                {/*
                  * A drawer rather than a dialog, because vaul is the only thing
                  * here that stops iOS Safari scrolling the page behind an
                  * overlay. `overflow: hidden` on html and body does not: Safari
                  * still scrolls the page once its toolbars collapse, and again
                  * whenever the keyboard covers part of the viewport. vaul pins
                  * the body and cancels the touch moves that would scroll it.
                  */}
                <Drawer open={open} onOpenChange={setOpen}>
                    <DrawerContent
                        className="h-[85vh] max-h-[85vh] flex flex-col"
                        // Leave the keyboard down. It would cover half of a sheet
                        // anchored to the bottom, and the list is what the user
                        // came to read; the field is one tap away.
                        onOpenAutoFocus={(event) => event.preventDefault()}
                    >
                        <DrawerTitle className="px-4 pb-3 pt-2 text-left text-lg font-semibold">
                            {placeholder}
                        </DrawerTitle>
                        <DrawerDescription className="sr-only">
                            {searchPlaceholder || placeholder}
                        </DrawerDescription>
                        {renderContent()}
                    </DrawerContent>
                </Drawer>
            </>
        );
    }

    return (
        // Modal keeps the popover clickable when the trigger is inside a modal Dialog
        <Popover open={open} onOpenChange={setOpen} modal={true}>
            <PopoverTrigger asChild>
                {trigger}
            </PopoverTrigger>
            <PopoverContent align={align} className={cn("w-(--radix-popover-trigger-width) p-0", className)}>
                {renderContent()}
            </PopoverContent>
        </Popover>
    );
}