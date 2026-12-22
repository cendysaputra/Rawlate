import { AppState, Platform } from 'react-native';
import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';

import { api, ApiError } from './api';
import { loadJson, saveJson } from './jsonStore';
import { loadSettings } from './settings';
import type { Job } from './types';
import { addWatched, currentWatched, isActive, jobMessage, type WatchedJob } from './watchedJobs';

// Tells the user when a chapter is done or failed while the app is closed.
// The phone asks the server from a background task, which the system runs every
// 15 minutes at the earliest and only while a chapter is waiting. No push service.

const TASK = 'rawlate-chapter-check';
const CHANNEL = 'chapters';
const STORE = 'watched-jobs';
const INTERVAL_MINUTES = 15;

/** One change to the list at a time: screens and the background task share it. */
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

const load = () => loadJson<WatchedJob[]>(STORE, []);

async function save(list: WatchedJob[]): Promise<void> {
  await saveJson(STORE, list);
  // The task only exists while there is something to wait for
  const registered = await TaskManager.isTaskRegisteredAsync(TASK);
  if (list.length && !registered) {
    await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: INTERVAL_MINUTES });
  } else if (!list.length && registered) {
    await BackgroundTask.unregisterTaskAsync(TASK);
  }
}

/** Permission to notify; asks once, then leaves it to the phone's settings. */
export async function allowNotifications(): Promise<boolean> {
  if (Platform.OS === 'android') {
    // Android 13+ only shows its question once a channel exists
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: 'Chapter selesai',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }
  const now = await Notifications.getPermissionsAsync();
  if (now.granted || !now.canAskAgain) return now.granted;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/** Ask the server about every waiting chapter; the ones that ended leave the list. */
async function check(tell: boolean): Promise<void> {
  const list = await load();
  if (!list.length) return save(list);
  const settings = await loadSettings();
  const left: WatchedJob[] = [];
  for (const w of settings.notifyDone ? currentWatched(list, settings.serverUrl, Date.now()) : []) {
    try {
      const job = await api.job(settings, w.id);
      const message = jobMessage(job);
      if (!message) {
        left.push(w);
      } else if (tell) {
        await Notifications.scheduleNotificationAsync({
          identifier: `job-${w.id}`,
          content: { ...message, data: { jobId: w.id } },
          trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
        });
      }
    } catch (e) {
      // Deleted on the server: nothing to tell. Anything else is asked again later.
      if (!(e instanceof ApiError && e.status === 404)) left.push(w);
    }
  }
  await save(left);
}

/** Tell the user when this chapter ends, if the app is closed by then. */
export async function notifyWhenDone(job: Job, server: string): Promise<void> {
  if (!isActive(job)) return;
  try {
    if (!(await loadSettings()).notifyDone || !(await allowNotifications())) return;
    await inOrder(async () => save(addWatched(await load(), { id: job.id, server, at: Date.now() })));
  } catch {
    // no notification: the chapter itself is unaffected
  }
}

/** Chapters the user has seen end in the app need no notification. */
export function seenInApp(jobs: Job[]): void {
  const ended = new Set(jobs.filter((j) => !isActive(j)).map((j) => j.id));
  if (!ended.size || AppState.currentState !== 'active') return;
  void inOrder(async () => {
    const list = await load();
    const left = list.filter((w) => !ended.has(w.id));
    if (left.length !== list.length) await save(left);
  }).catch(() => undefined);
}

/** Back in the app: drop what ended meanwhile, without a notification. */
export function refreshWatched(): void {
  void inOrder(() => check(false)).catch(() => undefined);
}

// Defined when the bundle loads (index.ts): the system starts it without any screen
TaskManager.defineTask(TASK, async () => {
  try {
    await inOrder(() => check(true));
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});
