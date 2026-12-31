import type { SVGProps } from 'react';

/** Pictures that the icon set has no match for, drawn like its own: 24 units, round ends, the text's color. */
type IconProps = SVGProps<SVGSVGElement>;

const Icon = ({ children, ...props }: IconProps) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
    {children}
  </svg>
);

export const BottleIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M9 9.5a3 3 0 0 1 6 0V20a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 1 9 20z" fill="currentColor" />
    <path d="M12 6.5v-3M9.5 3.500h5" />
  </Icon>
);

/** A car from behind, with the marks its tires leave. */
export const SkidIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5 11l1.6-4.4a2 2 0 0 1 1.9-1.300h7a2 2 0 0 1 1.9 1.300L19 11" />
    <rect x="3.5" y="10.5" width="17" height="5" rx="1.6" />
    <path d="M7 18.500c-1.8 1 .8 2-1 3.200M17 18.500c-1.8 1 .8 2-1 3.2" />
  </Icon>
);

export const MirrorIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M9 3h6M12 3v3" />
    <path d="M4.5 6h15A1.5 1.5 0 0 1 21 7.500l-1 7a2 2 0 0 1-2 1.700H6a2 2 0 0 1-2-1.700l-1-7A1.5 1.5 0 0 1 4.5 6z" />
    <path d="M8 13l3-4" />
  </Icon>
);

export const SmallMapIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="9.5" />
    <path d="M12 7l4 9.5-4-2.2-4 2.200z" fill="currentColor" />
  </Icon>
);

/** A solid arrow head with a curved line beside it, as on a game pad. */
export const SteerIcon = ({ right = false, ...props }: IconProps & { right?: boolean }) => (
  <svg viewBox="0 0 72 72" aria-hidden="true" {...props} style={{ ...props.style, transform: right ? 'scaleX(-1)' : undefined }}>
    <path d="M42 22.500L23 36l19 13.5-5-13.500z" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M12 14a33 33 0 0 0 0 44" fill="none" stroke="#bfefff" strokeWidth="2.5" strokeLinecap="round" opacity=".85" />
  </svg>
);

/** The driver of a car that can be raced: a white helmet with a pink stripe. */
export const HelmetIcon = (props: IconProps) => (
  <svg viewBox="0 0 48 48" aria-hidden="true" {...props}>
    <path d="M6 48c1-8 7-11 18-11s17 3 18 11z" fill="#1a0b1e" />
    <path d="M9 25C9 13 15 6 25 6s15 8 15 18c0 9-3 14-7 15H16c-5-1-7-6-7-14z" fill="#f4f5f7" />
    <path d="M20 6.500l9-.2 2 5-12 .3z" fill="#ff5cc8" />
    <path d="M14 20h25.800c.4 5-.4 8-2 10.500H19c-4 0-5.5-4-5-10.500z" fill="#16181d" />
    <path d="M17 22h11l-3 5h-7z" fill="#6f7c8c" opacity=".7" />
    <path d="M12 34l24-.5" stroke="#1a0b1e" strokeWidth="1.5" />
  </svg>
);
