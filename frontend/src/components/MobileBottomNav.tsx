import { useLocation, useNavigate } from "react-router-dom";
import { Home, Users, BookOpen, CalendarCheck, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

interface NavItem {
  id: string;
  icon: React.ElementType;
  label: string;
  path: string;
  isPrimaryCenter?: boolean;
  isActive: (pathname: string, search: string) => boolean;
}

const navItems: NavItem[] = [
  {
    id: "dashboard",
    icon: Home,
    label: "Dashboard",
    path: "/teacher/dashboard",
    isActive: (pathname) => pathname.startsWith("/teacher/dashboard"),
  },
  {
    id: "students",
    icon: Users,
    label: "Students",
    path: "/teacher/students",
    isActive: (pathname, search) => {
      if (!pathname.startsWith("/teacher/students")) return false;
      const tab = new URLSearchParams(search).get("tab");
      return tab !== "subjects";
    },
  },
  {
    id: "new-session",
    icon: Plus,
    label: "New",
    path: "/teacher/new-attendance",
    isPrimaryCenter: true,
    isActive: (pathname) => pathname === "/teacher/new-attendance",
  },
  {
    id: "sessions",
    icon: CalendarCheck,
    label: "Sessions",
    path: "/teacher/past-sessions",
    isActive: (pathname) =>
      pathname.startsWith("/teacher/past-sessions") ||
      pathname.startsWith("/session/") ||
      pathname.startsWith("/teacher/new-attendance/v1/") ||
      pathname.startsWith("/teacher/new-attendance/v2/"),
  },
  {
    id: "subjects",
    icon: BookOpen,
    label: "Subjects",
    path: "/teacher/students?tab=subjects",
    isActive: (pathname, search) => {
      if (!pathname.startsWith("/teacher/students")) return false;
      const tab = new URLSearchParams(search).get("tab");
      return tab === "subjects";
    },
  },
];

export function MobileBottomNav() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <nav
      aria-label="Teacher bottom navigation"
      className="fixed bottom-0 left-0 right-0 z-50 bg-background/95 backdrop-blur-xl border-t border-border safe-bottom lg:hidden xl:hidden 2xl:hidden"
    >
      <div className="grid grid-cols-5 items-center h-16 pb-safe">
        {navItems.map((item) => {
          const active = item.isActive(location.pathname, location.search);
          const Icon = item.icon;

          if (item.isPrimaryCenter) {
            return (
              <button
                key={item.id}
                type="button"
                aria-label="New Attendance Session"
                onClick={() => navigate(item.path)}
                className="flex flex-col items-center justify-center w-full h-full gap-0.5 touch-manipulation"
              >
                <div
                  className={cn(
                    "w-11 h-11 rounded-full flex items-center justify-center -mt-3 border-2 border-background transition-transform duration-200",
                    "bg-primary text-primary-foreground",
                    active ? "scale-105 ring-2 ring-primary/40" : "hover:scale-105"
                  )}
                >
                  <Icon className="w-6 h-6 stroke-[2.5]" />
                </div>
                <span
                  className={cn(
                    "text-[10px] font-semibold leading-none",
                    active ? "text-primary" : "text-foreground"
                  )}
                >
                  {item.label}
                </span>
              </button>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.path)}
              className={cn(
                "flex flex-col items-center justify-center w-full h-full gap-1 transition-colors duration-200",
                "min-h-[44px] touch-manipulation",
                active
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <div
                className={cn(
                  "p-1.5 rounded-xl transition-colors duration-200",
                  active && "bg-primary/10"
                )}
              >
                <Icon
                  className={cn(
                    "w-5 h-5 transition-transform duration-200",
                    active && "scale-105"
                  )}
                />
              </div>
              <span
                className={cn(
                  "text-[10px] font-medium leading-none",
                  active && "font-semibold"
                )}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
