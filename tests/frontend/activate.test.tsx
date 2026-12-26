import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as plugin from "../../src/frontend/index";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type TabComp = React.ComponentType<{ isVisible?: boolean }>;

function mountKopiaTab() {
  let TabComponent: TabComp | null = null;
  const railItems: Array<Record<string, unknown>> = [];
  const app = {
    registerRailItem(item: Record<string, unknown>) {
      railItems.push(item);
    },
    registerTab(id: string, component: TabComp) {
      if (id === "kopia") TabComponent = component;
    },
  };
  plugin.activate(app as never);
  expect(railItems.some((item) => item.id === "kopia")).toBe(true);
  if (!TabComponent) throw new Error("kopia tab was not registered");
  const Component = TabComponent;
  return render(<Component isVisible={true} />);
}

describe("kopia activate", () => {
  it("registers and renders the Kopia tab", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/mounts")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ snapshots: [] }), { status: 200 });
    });

    mountKopiaTab();
    expect(await screen.findByText("Local repository")).toBeTruthy();
    expect(screen.getByText("S3/B2")).toBeTruthy();
  });

  it("shows an error banner when fetching snapshots fails", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/mounts")) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response("backend offline", { status: 502 });
    });

    mountKopiaTab();
    await waitFor(() => {
      expect(screen.getByText(/backend offline/i)).toBeTruthy();
    });
    fireEvent.click(screen.getByText("S3/B2"));
    expect(screen.getByText("S3/B2")).toBeTruthy();
  });
});
