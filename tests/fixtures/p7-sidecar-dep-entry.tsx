import { createElement } from "react";
import { defineModule } from "#src/index";

/**
 * P7.8 夹具：entry 无 config.dependencies，旁车 modules.json 声明跨前后端依赖 p7-backend-only。
 *  该依赖无 web entry（纯后端方案），不应被判 missing-deps——office/files 事故同型。
 */
const definition = defineModule({
	name: "p7-sidecar-dep",
	description: "P7.8 旁车依赖夹具",
	version: "1.0.0",
	routes: [
		{
			path: "/p7-sidecar-dep",
			Component: () => createElement("div", null, "sidecar-dep"),
			handle: { title: "p7:sidecar-dep" },
		},
	],
});

export default definition;
