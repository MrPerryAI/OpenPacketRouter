import {runPracticeChecks, suggestChecks} from "../../cli/src/checks.js";

self.onmessage = ({data: {spec, options, suggest}}) => {
  self.postMessage(suggest ? suggestChecks(spec, options) : runPracticeChecks(spec, options));
};
