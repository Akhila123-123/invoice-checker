/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The sample expected-output file is read by the route in demo mode.
  outputFileTracingIncludes: { "/api/extract": ["./samples/expected.json"] },
};
export default nextConfig;
