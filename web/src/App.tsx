import { lazy, Suspense } from "react";
import { Route, Switch, Link, useRoute } from "wouter";
import { Brain, Orbit } from "lucide-react";
import { trpc } from "./lib/trpc";

import Home from "./pages/Home";
import SingleNote from "./pages/SingleNote";
import {AuthStatus} from "./components/AuthStatus"
import { ThemeDetail } from "./pages/ThemeDetailPage";

// Loaded on demand, so the map adds nothing to the time to write a note.
const MapPage = lazy(() => import("./pages/MapPage"));

export default function App() {
  const [onMap] = useRoute("/map");
  const { data: user, isLoading } = trpc.auth.me.useQuery(undefined, {
    staleTime: 1000 * 60 * 5,
  });

  if (isLoading) return null;

  // The map fills the screen and has its own way back.
  if (onMap && user) {
    return (
      <Suspense fallback={<div className="fixed inset-0 bg-[#05060a]" />}>
        <MapPage />
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <div className="flex-1">
        <nav className="p-4 flex items-center">
          <Link href="/">
            <div className="pt-6 pl-6">
              <div className="flex items-center gap-2 text-xl font-semibold text-gray-800 hover:opacity-80 transition">
                <Brain className="w-5 h-5" />
                <span>2ndBrain</span>
              </div>
            </div>
          </Link>

          <div className="ml-auto pt-6 flex items-center gap-4">
            {user && (
              <Link
                href="/map"
                className="flex items-center gap-1.5 text-sm text-gray-700 hover:text-gray-950 transition"
              >
                <Orbit className="w-4 h-4" />
                Map
              </Link>
            )}
            <AuthStatus />
          </div>
        </nav>

        {/* Login happens in front of the app (Cloudflare Access / basic auth). */}
        {!user ? (
          <div className="p-6 max-w-xl mx-auto text-gray-600">Not authorised.</div>
        ) : (
          <Switch>
            <Route path="/note/:id" component={SingleNote} />
            <Route path="/theme/:id" component={ThemeDetail} />
            <Route path="/" component={Home} />
          </Switch>
        )}
      </div>

      <div className="flex items-center justify-between text-sm text-gray-400 py-6 px-6">
        <div>notetaking at the speed of thought</div>

        <div className="flex items-center gap-2">
          <span>built with love by</span>
          <a
            href="mailto:devguy@duck.com"
            className="hover:text-gray-600 transition underline underline-offset-2"
          >
            Faktor_10
          </a>
        </div>
      </div>
    </div>
  );
}