import type {ButtonHTMLAttributes, ForwardRefExoticComponent, RefAttributes} from 'react'
import type {HowHandle, HowOptions} from './core.js'
export type HowTourProps = HowOptions & {pageKey?: string | number} &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick' | 'onClose' | 'children'> &
  Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>
export const HowTour: ForwardRefExoticComponent<HowTourProps & RefAttributes<HowHandle>>
