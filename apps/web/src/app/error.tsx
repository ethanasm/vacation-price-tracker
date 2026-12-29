"use client";

import { RouteErrorScreen, type RouteErrorProps } from "../components/route-error-screen";

/** Errors on any page outside /trips, which has its own. */
export default function RootError(props: Readonly<RouteErrorProps>) {
  return <RouteErrorScreen {...props} />;
}
