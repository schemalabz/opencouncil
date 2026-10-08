"use client"

import * as React from "react"
import * as CheckboxPrimitive from "@radix-ui/react-checkbox"
import { Check, Minus } from "lucide-react"

import { cn } from "./lib/utils"

const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      // Checked is the brand orange, so a tick reads as a choice made, not a
      // form filled; the tick pops in for the same reason. A partial selection
      // ("indeterminate") has the same fill with a dash instead of the tick.
      "group/checkbox peer h-4 w-4 shrink-0 rounded-sm border border-primary ring-offset-background transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[hsl(var(--orange-deep))] data-[state=checked]:bg-[hsl(var(--orange-deep))] data-[state=checked]:text-white data-[state=indeterminate]:border-[hsl(var(--orange-deep))] data-[state=indeterminate]:bg-[hsl(var(--orange-deep))] data-[state=indeterminate]:text-white",
      className
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      className={cn("flex items-center justify-center text-current animate-in zoom-in-50 duration-200")}
    >
      <Check className="h-4 w-4 group-data-[state=indeterminate]/checkbox:hidden" strokeWidth={2.6} />
      <Minus className="hidden h-4 w-4 group-data-[state=indeterminate]/checkbox:block" strokeWidth={2.6} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
))
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox }
