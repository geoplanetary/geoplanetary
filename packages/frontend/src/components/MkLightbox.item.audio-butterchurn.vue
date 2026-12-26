<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div :class="$style.root">
	<!-- keyを変えて要素ごと作り直すことで、AudioContextに繋いだ要素を確実に切り離す (onLoadErrorを参照) -->
	<audio v-bind="audioElManager.props.value" ref="audioEl"></audio>
	<canvas
		ref="canvasEl" :width="canvasManager.width.value" :height="canvasManager.height.value"
		data-gallery-click-action="media" :class="$style.visualizer" v-bind="$attrs"
	></canvas>
	<div v-if="!isPlaying" :class="$style.playIconWrapper">
		<div :class="$style.playIcon">
			<i class="ti ti-player-play"></i>
		</div>
	</div>
</div>
</template>

<script setup lang="ts">
import { useTemplateRef, ref, computed, watch, onBeforeUnmount } from 'vue';
import butterchurn from 'butterchurn';
import { Visualizer } from 'butterchurn';
import butterchurnPresets from 'butterchurn-presets';
import type { AudioHTMLAttributes } from 'vue';
import type { Content } from '@/components/MkLightbox.item.vue';
import type number from '@/filters/number';
import { prefer } from '@/preferences.js';

// クリック等のフォールスルーはキャンバスに渡す (ルートは全面を覆うので、その外側は背景として扱わせる)
defineOptions({
	inheritAttrs: false,
});

const props = defineProps<{
	content: Content;
	isPlaying: boolean;
	volume: number;
}>();

const emit = defineEmits<{
	(ev: 'loadedmetadata'): void;
}>();

const audioEl = useTemplateRef('audioEl');
const audioElManager = (() => {
	// AnalyserNodeはCORS的に読めない音源に対して無音を返すが、その際に例外もイベントも発生しない。
	// しかも一度 createMediaElementSource() に渡した要素は元の出力に戻せないため、
	// 「読み込み方を先に決める」「駄目なら要素ごと作り直す」の二段構えにする
	//
	// 読み込み方が変わったときと音源が差し替わったときに<audio>を作り直す。
	// 同じ要素を2度 createMediaElementSource() に渡すことはできないので、
	// グラフの組み直しが要る場面では必ず新しい要素を用意する必要がある

	function isSameOrigin(url: string) { return URL.parse(url, window.location.href)?.origin === window.location.origin; }

	const target = ref<Content['url']>();
	const isPlayRequested = ref<boolean>(false);
	const hasLoadedMetadata = ref<boolean>(false);
	const fallback = ref<boolean>(false);
	const resumeOnFallback = ref<boolean>(false);
	const isSameOriginContent = computed(() => isSameOrigin(props.content.url));
	const crossOriginMode = computed<'anonymous' | undefined>(() => (isSameOriginContent.value || fallback.value) ? undefined : 'anonymous');
	const audioGraphAvailable = computed(() => isSameOriginContent.value || crossOriginMode.value === 'anonymous');

	watch(() => props.content.url, (to) => {
		if (target.value === to) {
			return;
		}
		target.value = to;
		isPlayRequested.value = false;
		fallback.value = false;
		resumeOnFallback.value = false;
	}, { immediate: true });

	return {
		requestPlay() {
			isPlayRequested.value = true;
		},
		audioGraphAvailable,
		resumeOnFallback,
		props: computed(() => ({
			key: `${crossOriginMode.value ?? 'none'}\n${props.content.url}`,
			src: props.content.url,
			crossorigin: crossOriginMode.value,
			preload: 'metadata',
			onLoadeddata() {
				hasLoadedMetadata.value = true;
				emit('loadedmetadata');
			},
			onError() {
				// CORSヘッダを返さないサーバーでは crossorigin 付きの読み込みが失敗するが、
				// MediaErrorからは原因を判別できないので、理由を問わず一度だけCORS無しで読み直す
				// (本当に壊れているファイルなら再試行も失敗し、同じエラー状態に落ち着く)。
				// ただしメタデータまで読めていたならCORSは通過済みなので、再生中のネットワーク断や
				// デコード失敗を拾ってフォールバックしてしまわないようにする
				if (crossOriginMode.value !== 'anonymous' || hasLoadedMetadata.value) return;

				// 読み込み前に失敗しているので再生位置は0のまま。再生の要求だけ引き継げばよい
				resumeOnFallback.value = isPlayRequested.value;
				fallback.value = true;
			},
		} as AudioHTMLAttributes)),
	};
})();
const canvasEl = useTemplateRef('canvasEl');
const canvasManager = (() => {
	const canvasSize = ref(prefer.s['lightBox.milkdrop.canvasSize']);
	const canvasWidth = computed(() => canvasSize.value * 16);
	const canvasHeight = computed(() => canvasSize.value * 9);
	const onCanvasSizeChanged = ref<(width: number, height: number) => void | undefined>();
	watch(canvasSize, () => {
		onCanvasSizeChanged.value?.(canvasWidth.value, canvasHeight.value);
	});
	return {
		scale: canvasSize,
		width: canvasWidth,
		height: canvasHeight,
		scalechanged(handler: (width: number, height: number) => void) { onCanvasSizeChanged.value = handler; },
	};
})();

const audioGraph = new class {
	private audioCtx: AudioContext | undefined;
	private visCtx: Visualizer | undefined;
	private audioSource: MediaElementAudioSourceNode | undefined;
	private gainNode: GainNode | undefined;
	constructor() {
		try {
			this.audioCtx = new AudioContext();
		} catch (err) {
			console.error('Visualizer: Failed to build audio graph\n', err);
		}
	}

	public get audioStatus() {
		if (!this.audioCtx) {
			return 'graphUnavailable';
		}
		if (!this.gainNode || !this.audioSource) {
			return 'disconnected';
		}
		return 'running';
	}

	public get visualizerStatus() {
		if (!this.visCtx) {
			return 'not_ready';
		}
		return 'ready';
	}

	public get gain(): number {
		if (this.gainNode) {
			return this.gainNode.gain.value;
		} else {
			return 0;
		}
	}
	public set gain(value: number) {
		if (this.gainNode) {
			this.gainNode.gain.value = value;
		}
	}

	public get presetCycleTime() { return this.presetSelector.getPresetCycleTime(); }
	public set presetCycleTime(millisecond: number) { this.presetSelector.setPresetCycleTime(millisecond); }
	public setPreset(key: string, duration = 0) { this.presetSelector.setPreset(key, duration); }

	public get framerateLimit() { return this.animator.getFranerateLimit(); }
	public set framerateLimit(value: number) { this.animator.setFramerateLimit(value); }

	public resumeAudio() {
		if (this.audioCtx?.state !== 'suspended') { return; }
		return this.audioCtx.resume();
	}
	public connectAudio(el: HTMLAudioElement) {
		if (!this.audioCtx) {
			el.volume = props.volume;
			return;
		}
		this.audioSource = this.audioCtx.createMediaElementSource(el);
		this.gainNode = this.audioCtx.createGain();
		el.volume = 1;
		this.gainNode.gain.value = props.volume;
		if (this.visCtx) {
			this.visCtx.connectAudio(this.audioSource);
		}
		this.audioSource.connect(this.gainNode).connect(this.audioCtx.destination);
	}
	public disconnectAudio() {
		if (this.audioSource && this.gainNode) {
			this.audioSource.disconnect(this.gainNode);
		}
		if (this.audioCtx && this.gainNode) {
			this.gainNode.disconnect(this.audioCtx.destination);
		}
		if (this.visCtx && this.audioSource) {
			this.visCtx.disconnectAudio(this.audioSource);
		}
		this.gainNode = undefined;
		this.audioSource = undefined;
	}

	public connectCanvas(el: HTMLCanvasElement) {
		if (!this.audioCtx) {
			console.warn('Visualizer: Invalid state, AudioContext not initialized. ignoreing');
			return;
		}
		if (this.visCtx) {
			this.visCtx.setCanvas(el);
			return;
		}
		try {
			this.visCtx = butterchurn.default.createVisualizer(this.audioCtx, el, {
				width: canvasManager.width.value,
				height: canvasManager.height.value,
				mesh_width: prefer.s['lightBox.milkdrop.meshSize'] * 4,
				mesh_height: prefer.s['lightBox.milkdrop.meshSize'] * 3,
			});
			canvasManager.scalechanged((w, h) => {
				this.visCtx?.setRendererSize(w, h);
			});
			this.visCtx.loadPreset(this.presetSelector.getPreset());
			if (this.audioSource) {
				this.visCtx.connectAudio(this.audioSource);
			}
			this.animator.setFramerateLimit((() => {
				const p = prefer.s['lightBox.milkdrop.framerateLimit'];
				return Number.isFinite(p) && p > 0 ? p : Number.POSITIVE_INFINITY;
			})());
			this.animator.start();
			this.presetSelector.onPresetChanged((p, d) => {
				this.visCtx?.loadPreset(p, d);
			});
			this.presetSelector.setPresetCycleTransition(prefer.s['lightBox.milkdrop.presetTransitionDuration'] * 1000);
			this.presetSelector.setPresetCycleTime(prefer.s['lightBox.milkdrop.cycleDuration'] * 1000);
		} catch (err) {
			console.error('Visualizer: Failed to initialize butterchurn\n', err);
		}
	}

	public resize(size: { width: number, height: number }) {
		this.visCtx?.setRendererSize(size.width, size.height);
	}

	private presetSelector = (() => {
		const presetPool = butterchurnPresets.getPresets();
		const presetKeys: Set<string> = new Set(Object.keys(presetPool));
		const shufflePreset = () => presetKeys.values().drop((Math.random() * presetKeys.size) % presetKeys.size).next().value;
		let currentPreset = (() => {
			const next = shufflePreset();
			if (!next) {
				throw new Error('Visualizer: Available preset not found');
			}
			return next;
		})();
		let presetTT = 0;
		let presetCT = Number.POSITIVE_INFINITY;
		let presetCycler: number | undefined;
		let presetChanged: ((preset: unknown, duration: number) => void) | undefined;
		const stopPresetCycler = () => {
			if (presetCycler === undefined) { return; }
			window.clearTimeout(presetCycler);
			presetCycler = undefined;
		};
		const startPresetCycler = () => {
			stopPresetCycler();
			if (Number.isFinite(presetCT) && presetCT > 0) {
				const setNewPreset = () => {
					presetCycler = window.setTimeout(setNewPreset, presetCT);
					const nextPreset = shufflePreset();
					if (!nextPreset) {
						console.warn('Visualizer BUG: reached end of entries');
						return;
					}
					currentPreset = nextPreset;
					presetChanged?.(presetPool[currentPreset], presetTT / 1000);
				};
				presetCycler = window.setTimeout(setNewPreset, presetCT);
			}
		};
		const manualSetPreset = (key: string, duration: number) => {
			const p = presetPool[key];
			if (!p) {
				console.warn(`Visualizer: Preset "${key}" not found`);
				return;
			}
			currentPreset = key;
			stopPresetCycler();
			presetChanged?.(presetPool[currentPreset], (Number.isFinite(duration) && duration > 0) ? duration / 1000 : 0);
			startPresetCycler();
		};
		return {
			getPresetCycleTime() { return presetCT; },
			setPresetCycleTime(millisecond: number) {
				if (Number.isFinite(millisecond) && millisecond > 0) {
					presetCT = millisecond;
				} else {
					presetCT = Number.POSITIVE_INFINITY;
				}
				startPresetCycler();
			},
			getPresetCycleTransition() { return presetTT; },
			setPresetCycleTransition(millisecond: number) { presetTT = millisecond; },
			setPreset: manualSetPreset,
			getPreset() { return presetPool[currentPreset]; },
			teardown() {
				presetCT = Number.POSITIVE_INFINITY;
				stopPresetCycler();
			},
			onPresetChanged(handler: (preset: unknown, duration: number) => void) { presetChanged = handler; },
		};
	})();

	private animator = (() => {
		let requestId = 0;
		let beginTick: number | null = null;
		let currentFrame = 0;
		let frLimit = Number.POSITIVE_INFINITY;

		const render = () => {
			if (!this.visCtx) {
				return;
			}
			this.visCtx.render({});
		};

		function suc(timestamp: number = performance.now()): void {
			requestId = window.requestAnimationFrame(suc);
			if (beginTick === null) {
				beginTick = timestamp;
				currentFrame = 0;
				render();
				return;
			}
			if (frLimit <= 0) {
				return;
			}
			if (!Number.isFinite(frLimit)) {
				render();
				return;
			}
			const desiredFrameWait = 1000 / frLimit;
			const lastTick = beginTick + desiredFrameWait * currentFrame;
			const waitTime = timestamp - lastTick;
			if (waitTime < desiredFrameWait) {
				return;
			}
			currentFrame = ((timestamp - beginTick) / desiredFrameWait) | 0;
			render();
		}

		function stop() {
			window.cancelAnimationFrame(requestId);
			requestId = 0;
			beginTick = null;
		}

		return {
			getFranerateLimit() { return frLimit; },
			setFramerateLimit(value: number) {
				const running = requestId !== 0;
				if (running) {
					stop();
				}
				frLimit = value;
				if (running) {
					suc();
				}
			},
			start: suc,
			stop,
		};
	})();

	public teardown() {
		this.disconnectAudio();
		this.presetSelector.teardown();
		this.animator.stop();
		this.audioCtx?.close().catch(err => {
			console.error('Failed to close AudioContext:', err);
		});
		this.audioCtx = undefined;
	}
}();

watch(() => props.volume, (to) => {
	if (audioGraph.audioStatus === 'running') {
		audioGraph.gain = to;
	} else if (audioEl.value) {
		audioEl.value.volume = to;
	}
});

const audioSignalAbortController = ref<AbortController | undefined>();
watch(audioEl, (to) => {
	audioSignalAbortController.value?.abort();
	audioSignalAbortController.value = undefined;
	audioGraph.disconnectAudio();
	if (to) {
		if (audioElManager.audioGraphAvailable.value) {
			audioGraph.connectAudio(to);
		}

		audioSignalAbortController.value = new AbortController();
		const signal = audioSignalAbortController.value.signal;

		// 再生状態: メディア要素のイベントを唯一の情報源にすることで、このコンポーネント経由でない
		// 操作 (コントロール・キーボード・OSのメディアキー等) でも波形の描画と同期がとれる
		const on = (type: keyof HTMLMediaElementEventMap, listener: () => void) => { to.addEventListener(type, listener, { signal }); };
		on('play', () => {
			audioElManager.requestPlay();
			audioGraph.resumeAudio();
		});

		if (!to.paused) audioGraph.resumeAudio();

		if (audioElManager.resumeOnFallback.value) {
			audioElManager.resumeOnFallback.value = false;
			to.play().catch(err => {
				if (_DEV_) console.warn('Failed to play media:', err);
			});
		}
	}
}, { immediate: true });

watch(canvasEl, (to) => {
	if (to) {
		audioGraph.connectCanvas(to);
	}
});

onBeforeUnmount(() => {
	audioGraph.teardown();
});

defineExpose({
	audioEl,
});
</script>

<style module lang="scss">
.root {
	position: absolute;
	inset: 0;
	display: grid;
	place-items: center;
}

.visualizer {
	display: block;
	user-select: none;
	// 100cqw / 100cqhの基準はMkLightbox.item.vueの.contentWrapper (= paddingを除いた実際の表示領域)
	width: min(100cqw, calc(100cqh * 16 / 9));
	height: auto;
	aspect-ratio: 16 / 9;
	background: var(--MI_THEME-panel);
}

.playIconWrapper {
	position: absolute;
	top: 0;
	left: 0;
	width: 100%;
	height: 100%;
	display: grid;
	place-items: center;
	pointer-events: none;
}

.playIcon {
	display: grid;
	place-items: center;
	width: 50px;
	height: 50px;
	border-radius: 100%;
	font-size: 120%;
	background: var(--MI_THEME-accent);
	color: var(--MI_THEME-fgOnAccent);
	scale: 1;
	transition: scale 100ms ease;
}

// アイコン自体はクリックを受け取らないので、hoverは下のcanvas要素を経由して拾う
.visualizer:hover~.playIconWrapper .playIcon {
	scale: 1.2;
}
</style>
