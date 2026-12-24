import {runPracticeChecks} from "../../cli/src/checks.js";

self.onmessage = ({data: {spec, options}}) => {
  self.postMessage(runPracticeChecks(spec, options));
};
