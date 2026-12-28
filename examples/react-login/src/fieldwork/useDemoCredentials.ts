import { useEffect, useState, type RefObject } from "react";

export function useDemoCredentials(form: RefObject<HTMLFormElement | null>) {
  const [filled, setFilled] = useState(false);

  function fill(email: string, password: string, replace: boolean) {
    const username = form.current?.elements.namedItem("username");
    const passwordInput = form.current?.elements.namedItem("password");
    if (!(username instanceof HTMLInputElement) || !(passwordInput instanceof HTMLInputElement)) return;
    if (!replace && ((username.value && username.value !== email) ||
      (passwordInput.value && passwordInput.value !== password))) return false;

    username.value = email;
    passwordInput.value = password;
    setFilled(true);
    form.current?.querySelector<HTMLButtonElement>("button.primary")?.focus();
    return true;
  }

  useEffect(() => {
    const node = form.current;
    if (!filled || !node) return;
    const clearOnEdit = ({ target }: Event) => {
      if (target instanceof HTMLInputElement && (target.name === "username" || target.name === "password")) {
        setFilled(false);
      }
    };
    node.addEventListener("input", clearOnEdit);
    return () => node.removeEventListener("input", clearOnEdit);
  }, [filled, form]);

  return {
    fill,
    notice: filled ? "Demo credentials filled. You can sign in now." : "",
  };
}
