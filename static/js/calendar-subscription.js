function isAppleCalendarDevice() {
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return /^(?:Mac|iPhone|iPad|iPod)/i.test(platform);
}
