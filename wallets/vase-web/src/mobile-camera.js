const appleTablet = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
export const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || appleTablet;
export const showCamera = mobile && location.protocol !== 'chrome-extension:'
  && typeof navigator.mediaDevices?.getUserMedia === 'function';
