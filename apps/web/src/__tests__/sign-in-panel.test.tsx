import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { SignInPanel } from "../components/settings/sign-in-panel";
import { api, type User } from "../lib/api";
import { redirectTo } from "../lib/navigation";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("../lib/navigation", () => ({ redirectTo: jest.fn() }));
jest.mock("../lib/api", () => ({ api: { auth: { options: jest.fn(), me: jest.fn() } } }));

const options = api.auth.options as jest.Mock;
const me = api.auth.me as jest.Mock;
const user = (methods: string[]) =>
  ({ id: "1", email: "a@b.com", sign_in_methods: methods }) as unknown as User;

beforeEach(() => {
  jest.clearAllMocks();
  options.mockResolvedValue({ apple: true });
  me.mockResolvedValue({});
  globalThis.history.replaceState(null, "", "/trips/settings");
});

it.each([
  ["google", "Apple", "https://localhost:8000/v1/auth/apple/start?connect=true"],
  ["apple", "Google", "https://localhost:8000/v1/auth/google/start?connect=true"],
])("an account with %s can connect %s", async (has, missing, url) => {
  render(<SignInPanel user={user([has])} />);
  await userEvent.click(await screen.findByRole("button", { name: `Connect ${missing}` }));
  expect(redirectTo).toHaveBeenCalledWith(url);
  // The session is renewed first.
  expect(me.mock.invocationCallOrder[0]).toBeLessThan((redirectTo as jest.Mock).mock.invocationCallOrder[0]);
  expect(screen.getAllByText("Connected")).toHaveLength(1);
});

it("has nothing to connect once both are", async () => {
  render(<SignInPanel user={user(["google", "apple"])} />);
  expect(await screen.findAllByText("Connected")).toHaveLength(2);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("shows nothing where the server has no Apple sign-in", async () => {
  options.mockResolvedValue({ apple: false });
  const { container } = render(<SignInPanel user={user(["google"])} />);
  await Promise.resolve();
  expect(container).toBeEmptyDOMElement();
});

it.each([
  ["connected=apple", toast.success, "Apple connected"],
  ["error=apple_in_use", toast.error, "Apple was not connected"],
  ["error=google_in_use", toast.error, "Google was not connected"],
  ["error=apple", toast.error, "The sign-in was not connected"],
])("says once what came back: %s", (query, say, title) => {
  globalThis.history.replaceState(null, "", `/trips/settings?${query}`);
  render(<SignInPanel user={user(["google"])} />);
  expect(say).toHaveBeenCalledWith(title, expect.anything());
  expect(globalThis.location.search).toBe("");
});
