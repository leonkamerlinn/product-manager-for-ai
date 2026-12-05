// The tab title: how many tasks need you, then the page, then the app. "(2) #12 Fix login · Plan desk".
import { useEffect } from 'react';

const APP = 'Plan desk';
let count = 0;
let page: string | null = null;

export function pageTitle(needsYou: number, name: string | null): string {
  return `${needsYou ? `(${needsYou}) ` : ''}${name ? `${name} · ` : ''}${APP}`;
}

function apply() {
  document.title = pageTitle(count, page);
}

/** The number in front of every title: tasks waiting for the user, over all projects. */
export function setNeedsYouCount(n: number) {
  count = n;
  apply();
}

/** Names the open page in the tab title, until the page goes away. */
export function usePageTitle(name: string | null) {
  useEffect(() => {
    page = name;
    apply();
    return () => {
      page = null;
      apply();
    };
  }, [name]);
}
