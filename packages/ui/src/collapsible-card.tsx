"use client"

import * as React from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "./lib/utils"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible"

interface CollapsibleCardProps {
  icon?: React.ReactNode
  title: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  /** When set, the card gets an anchor id and auto-opens when the URL hash matches */
  id?: string
  /** Server-render children while closed (hidden via CSS) so crawlers read the text */
  ssrContent?: boolean
  className?: string
}

const BORDER_RADIUS = "0.5rem"
const BORDER_WIDTH = "1.5px"

export function CollapsibleCard({
  icon,
  title,
  children,
  defaultOpen = false,
  id,
  ssrContent = false,
  className,
}: CollapsibleCardProps) {
  const [open, setOpen] = React.useState(defaultOpen)

  // Auto-open and scroll when URL hash matches this card's id.
  // Scroll is delayed so the card can expand before the browser calculates position.
  React.useEffect(() => {
    if (!id) return

    const openAndScroll = () => {
      if (window.location.hash === `#${id}`) {
        setOpen(true)
        setTimeout(() => {
          document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 200)
      }
    }

    openAndScroll()
    window.addEventListener('hashchange', openAndScroll)
    return () => window.removeEventListener('hashchange', openAndScroll)
  }, [id])

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div id={id} data-slot="card" className={cn("group/collapsible rounded-lg shadow-xs overflow-hidden", className)}>
        <div
          data-slot="card-frame"
          className={cn(
            "w-full h-full rounded-lg p-[1.5px] transition-all duration-300 bg-linear-to-r/srgb",
            "from-gray-300/40 via-gray-200/30 to-gray-300/40",
            open && "from-[#fc550a]/30 via-[#a4c0e1]/30 to-[#fc550a]/30",
            "group-hover/collapsible:from-[#fc550a] group-hover/collapsible:via-[#a4c0e1] group-hover/collapsible:to-[#fc550a]",
            "group-hover/collapsible:bg-size-[200%_100%] group-hover/collapsible:running"
          )}
          style={{
            animation: "gradientFlow 5s ease infinite",
            animationPlayState: "paused",
            borderRadius: BORDER_RADIUS,
          }}
        >
          <div
            className="w-full h-full bg-card"
            style={{ borderRadius: `calc(${BORDER_RADIUS} - ${BORDER_WIDTH})` }}
          >
            <CollapsibleTrigger asChild>
              <button className="w-full p-4 flex items-center justify-between hover:bg-muted/20 transition-colors">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {icon && (
                    <div className="text-muted-foreground group-hover/collapsible:text-[#fc550a] transition-colors shrink-0">
                      {icon}
                    </div>
                  )}
                  <span className="font-medium text-sm text-left truncate">{title}</span>
                </div>
                <ChevronDown className={cn(
                  "w-4 h-4 text-muted-foreground transition-transform shrink-0 ml-2",
                  open && "rotate-180"
                )} />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent
              forceMount={ssrContent ? true : undefined}
              className={cn("border-t border-border", ssrContent && "data-[state=closed]:hidden")}
            >
              {children}
            </CollapsibleContent>
          </div>
        </div>
      </div>
    </Collapsible>
  )
}
