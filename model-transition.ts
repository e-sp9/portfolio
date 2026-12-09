export type ModelDirection = -1 | 0 | 1;

export const MODEL_TRANSITION_SECONDS = 0.35;
export const MODEL_SLIDE_DISTANCE = 0.65;
export const MODEL_ENTER_SCALE = 0.85;

export function modelTransitionProgress(elapsed: number) {
    const t = Math.min(Math.max(elapsed / MODEL_TRANSITION_SECONDS, 0), 1);
    return 1 - (1 - t) ** 5;
}
