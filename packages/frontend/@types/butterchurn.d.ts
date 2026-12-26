/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

declare module 'butterchurn' {
	export class Visualizer {
		constructor(audioContext: AudioContext, canvas: HTMLCanvasElement, opts: {
			width?: number; // default: 1200
			height?: number; // default: 900
			mesh_width?: number; // default: 48
			mesh_height?: number; // default: 36
			pixelRatio?: number; // default: window.devicePixelRatio ?? 1
			textureRatio?: number; // default: 1
			outputFXAA?: boolean; // default: false
			deterministic?: boolean;
			testMode?: boolean;
		});
		loseGLContext(): void;
		connectAudio(audioNode: AudioNode): void;
		disconnectAudio(audioNode: AudioNode): void;
		async loadPreset(presetMap: unknown, blendTime: number = 0): Promise<void>;
		loadExtraImages(imageData: unknown): void;
		setRendererSize(width: number, height: number, opts: {} = {}): void;
		setInternalMeshSize(width: number, height: number): void;
		setOutputAA(useAA: unknown): void;
		setCanvas(canvas: HTMLCanvasElement): void;
		render(opts: {}): unknown;
		launchSongTitleAnim(text: string): void;
	}
	export default {
		default: class Butterchurn {
			static createVisualizer(context: AudioContext, canvas: HTMLCanvasElement, opts: {
			width?: number; // default: 1200
			height?: number; // default: 900
			mesh_width?: number; // default: 48
			mesh_height?: number; // default: 36
			pixelRatio?: number; // default: window.devicePixelRatio ?? 1
			textureRatio?: number; // default: 1
			outputFXAA?: boolean; // default: false
			deterministic?: boolean;
			testMode?: boolean;
			}): Visualizer;
		}
	}
}

declare module 'butterchurn-presets' {
	function getPresets(): { [K: string]: unknown };
}
