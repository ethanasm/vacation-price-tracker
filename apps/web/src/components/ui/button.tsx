import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "../../lib/utils"

const FILLED = "bg-[var(--wf-primary)] text-[var(--wf-on-primary)] border-[var(--wf-primary)]"
const OUTLINED = "bg-transparent text-[var(--wf-ink)] border-[var(--wf-ink)]"

const buttonVariants = cva(
  "relative inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--wf-radius-control)] border-2 text-[15px] font-bold transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)] disabled:cursor-default disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: FILLED,
        outline: OUTLINED,
        secondary: OUTLINED,
        ghost: "bg-transparent text-[var(--wf-ink)] border-transparent",
        destructive:
          "bg-transparent text-[var(--wf-stop)] border-[var(--wf-stop)]",
        "destructive-solid":
          "bg-[var(--wf-stop)] text-[var(--wf-on-status)] border-[var(--wf-stop)]",
        link: "min-h-11 border-transparent bg-transparent text-[var(--wf-blue)] underline-offset-4 hover:underline",
      },
      size: {
        default: "px-4",
        sm: "px-3 text-sm",
        lg: "px-6 text-base",
        icon: "min-w-11 px-2.5",
        "icon-sm": "min-w-11 px-2",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
