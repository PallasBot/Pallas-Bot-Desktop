import type { ButtonHTMLAttributes } from "react";
import type { LucideIcon } from "lucide-react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "quiet" | "danger";
  icon?: LucideIcon;
};

export function Button({ variant = "secondary", icon: Icon, children, ...props }: ButtonProps) {
  return (
    <button type="button" className={`btn btn-${variant}`} {...props}>
      {Icon && <Icon size={16} />}
      {children}
    </button>
  );
}
