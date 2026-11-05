// Passes raw mic samples to the page, tagged with the frame they started on, so a take can
// be cut to the exact sample where the count-in ended.
class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      const samples = channel.slice();
      this.port.postMessage({ frame: currentFrame, samples }, [samples.buffer]);
    }
    return true;
  }
}

registerProcessor("mouthpiece-capture", CaptureProcessor);
